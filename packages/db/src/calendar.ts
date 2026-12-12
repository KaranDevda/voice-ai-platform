import { and, eq, sql } from "drizzle-orm";
import { assertAuthorized, decryptSecret, encryptSecret, parseKey, type AuthUser } from "@voiceai/auth";
import { orgSettingsSchema } from "@voiceai/shared";
import { writeAudit } from "./audit";
import { withOrg, type Db } from "./client";
import { assertKyc } from "./platform-admin";
import { callBookings, calendarConnections, leads, organizations, smsMessages } from "./schema";

export class CalendarError extends Error {}

/** What is saved (encrypted) for a connected Google account. The refresh token is the long-lived secret. */
export interface StoredTokens { accessToken: string; refreshToken: string; expiresAt: number }
export type CalendarSettings = ReturnType<typeof orgSettingsSchema.parse>["calendar"];

const key = () => {
  const k = process.env.SECRETS_ENCRYPTION_KEY ?? process.env.MFA_ENCRYPTION_KEY;
  if (!k) throw new CalendarError("the server has no encryption key set, so the Google sign-in cannot be stored");
  return parseKey(k);
};
const seal = (t: StoredTokens) => encryptSecret(JSON.stringify(t), key());
const open = (enc: string): StoredTokens => JSON.parse(decryptSecret(enc, key())) as StoredTokens;

// ------------------------------------------------------------------------------------------ the settings page (a signed-in admin)

export interface CalendarStatus { connected: boolean; email: string | null; status: "ok" | "needs_reconnect" | "error" | null; lastError: string | null; connectedAt: Date | null }

export async function getCalendarStatus(db: Db, actor: AuthUser): Promise<CalendarStatus> {
  assertAuthorized(actor, "org_settings.read");
  return withOrg(db, actor.orgId, async (tx) => {
    const [c] = await tx.select({ email: calendarConnections.accountEmail, status: calendarConnections.status, lastError: calendarConnections.lastError, createdAt: calendarConnections.createdAt }).from(calendarConnections);
    return c ? { connected: true, email: c.email, status: c.status, lastError: c.lastError, connectedAt: c.createdAt } : { connected: false, email: null, status: null, lastError: null, connectedAt: null };
  });
}

/** Saves (or replaces) the organisation's Google connection after the admin said yes on Google's page. */
export async function saveCalendarConnection(db: Db, actor: AuthUser, t: StoredTokens & { email: string | null }) {
  assertAuthorized(actor, "org_settings.write");
  const credentialsEnc = seal({ accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt });
  return withOrg(db, actor.orgId, async (tx) => {
    await tx.insert(calendarConnections).values({ orgId: actor.orgId, connectedBy: actor.id, accountEmail: t.email, credentialsEnc, status: "ok", lastError: null })
      .onConflictDoUpdate({ target: calendarConnections.orgId, set: { connectedBy: actor.id, accountEmail: t.email, credentialsEnc, status: "ok", lastError: null, updatedAt: new Date() } });
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "calendar.connect", entity: "calendar_connections", after: { provider: "google", email: t.email } });
  });
}

/** Disconnects. Returns the refresh token so the caller can also revoke it at Google. Existing events stay in the calendar. */
export async function removeCalendarConnection(db: Db, actor: AuthUser): Promise<{ refreshToken: string | null }> {
  assertAuthorized(actor, "org_settings.write");
  return withOrg(db, actor.orgId, async (tx) => {
    const [c] = await tx.select({ enc: calendarConnections.credentialsEnc }).from(calendarConnections);
    if (!c) return { refreshToken: null };
    await tx.delete(calendarConnections).where(eq(calendarConnections.orgId, actor.orgId));
    await writeAudit(tx, { orgId: actor.orgId, actorUserId: actor.id, action: "calendar.disconnect", entity: "calendar_connections" });
    let refreshToken: string | null = null;
    try { refreshToken = open(c.enc).refreshToken; } catch { /* unreadable: nothing to revoke */ }
    return { refreshToken };
  });
}

// ------------------------------------------------------------------------------------------ the voice service and worker (the system, for one organisation)

export interface OrgCalendar { tokens: StoredTokens; email: string | null; status: "ok" | "needs_reconnect" | "error"; settings: CalendarSettings }

/** The organisation's calendar and settings, or null when none is connected (or it needs reconnecting: nothing can be done until then). */
export async function loadOrgCalendar(db: Db, orgId: string): Promise<OrgCalendar | null> {
  return withOrg(db, orgId, async (tx) => {
    const [c] = await tx.select({ enc: calendarConnections.credentialsEnc, email: calendarConnections.accountEmail, status: calendarConnections.status }).from(calendarConnections);
    if (!c || c.status === "needs_reconnect") return null;
    const [o] = await tx.select({ s: organizations.settingsJson }).from(organizations).where(eq(organizations.id, orgId));
    return { tokens: open(c.enc), email: c.email, status: c.status, settings: orgSettingsSchema.parse(o?.s ?? {}).calendar };
  });
}

/** Remembers a refreshed access token so the next call does not need to ask Google again. */
export async function saveRefreshedTokens(db: Db, orgId: string, t: StoredTokens) {
  await withOrg(db, orgId, (tx) => tx.update(calendarConnections).set({ credentialsEnc: seal(t), updatedAt: new Date(), lastCheckedAt: new Date() }).where(eq(calendarConnections.orgId, orgId)));
}

/** Records how the connection is doing, for the Settings page. "needs_reconnect" stops further tries until an admin connects again. */
export async function setCalendarHealth(db: Db, orgId: string, status: "ok" | "needs_reconnect" | "error", error: string | null) {
  await withOrg(db, orgId, (tx) => tx.update(calendarConnections).set({ status, lastError: error ? error.slice(0, 300) : null, lastCheckedAt: new Date(), updatedAt: new Date() }).where(eq(calendarConnections.orgId, orgId)));
}

export async function setBookingEvent(db: Db, orgId: string, bookingId: string, e: { eventId: string; link: string | null }) {
  await withOrg(db, orgId, (tx) => tx.update(callBookings).set({ calendarEventId: e.eventId, calendarLink: e.link, calendarStatus: "created", calendarError: null }).where(eq(callBookings.id, bookingId)));
}

export async function setBookingCalendarFailed(db: Db, orgId: string, bookingId: string, error: string) {
  await withOrg(db, orgId, (tx) => tx.update(callBookings).set({ calendarStatus: "failed", calendarError: error.slice(0, 300) }).where(eq(callBookings.id, bookingId)));
}

// ------------------------------------------------------------------------------------------ reminders (worker)

export interface DueReminder { id: string; orgId: string; leadId: string; callerName: string; scheduledFor: Date; language: "en" | "hi" | "hinglish" }

/** The text the caller gets. Short, plain, with the time in India time. */
export function reminderText(r: { callerName: string; scheduledFor: Date; language: "en" | "hi" | "hinglish" }): string {
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" }).format(r.scheduledFor);
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).format(r.scheduledFor).toUpperCase();
  const first = r.callerName.split(" ")[0] ?? r.callerName;
  if (r.language === "hi") return `नमस्ते ${first}, याद दिलाने के लिए: हमारी team की आपसे call ${day} को ${time} (भारतीय समय) पर तय है। बदलाव चाहिए तो इसी message का जवाब दें।`;
  if (r.language === "hinglish") return `Hi ${first}, reminder: हमारी team आपको ${day} को ${time} (India time) पर call करेगी। कुछ बदलना हो तो इसी message का reply करें।`;
  return `Hi ${first}, a reminder: our team will call you on ${day} at ${time} (India time). Reply to this message if you need to change it.`;
}

/**
 * Queues one WhatsApp / SMS reminder for every booking that is due (the normal texting worker then sends it, inside the calling hours and never to
 * Do Not Disturb). Each booking is claimed with an atomic update first, so it is reminded once even if two workers run. Returns how many were queued.
 */
export async function queueBookingReminders(db: Db, limit = 20): Promise<number> {
  const r = await db.execute<{ id: string; org_id: string; lead_id: string; caller_name: string; scheduled_for: Date | string; language: "en" | "hi" | "hinglish" }>(sql`select * from worker_booking_reminders_due(${limit})`);
  let queued = 0;
  for (const x of r.rows) {
    const due: DueReminder = { id: x.id, orgId: x.org_id, leadId: x.lead_id, callerName: x.caller_name, scheduledFor: new Date(x.scheduled_for), language: x.language };
    const ok = await withOrg(db, due.orgId, async (tx) => {
      const [claimed] = await tx.update(callBookings).set({ reminderSentAt: new Date() }).where(and(eq(callBookings.id, due.id), sql`${callBookings.reminderSentAt} is null`)).returning({ id: callBookings.id });
      if (!claimed) return false; // another worker got it
      const [org] = await tx.select({ s: organizations.settingsJson }).from(organizations).where(eq(organizations.id, due.orgId));
      const cfg = orgSettingsSchema.parse(org?.s ?? {}).sms;
      let kycOk = true;
      try { await assertKyc(tx, due.orgId); } catch { kycOk = false; }
      const [lead] = await tx.select({ teamId: leads.teamId }).from(leads).where(eq(leads.id, due.leadId));
      if (!kycOk) { await writeAudit(tx, { orgId: due.orgId, teamId: lead?.teamId, action: "booking.reminder_skipped", entity: "call_bookings", entityId: due.id, after: { reason: "kyc" } }); return false; }
      await tx.insert(smsMessages).values({ orgId: due.orgId, leadId: due.leadId, direction: "outbound", body: reminderText(due), channel: cfg.followUpChannel, waTemplate: cfg.followUpChannel === "whatsapp" && cfg.followUpTemplate ? cfg.followUpTemplate : null });
      await writeAudit(tx, { orgId: due.orgId, teamId: lead?.teamId, action: "booking.reminder", entity: "call_bookings", entityId: due.id, after: { channel: cfg.followUpChannel } });
      return true;
    });
    if (ok) queued++;
  }
  return queued;
}
