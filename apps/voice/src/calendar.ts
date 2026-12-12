/**
 * Google Calendar for the live call. Two jobs:
 *  1. Availability: the organisation's busy times are loaded in the background when the call starts, so while the caller is choosing a time
 *     the booking flow can answer "free or busy" instantly, with no network wait inside the conversation.
 *  2. After a booking is confirmed: the event is created (and an earlier booking changed in the same call is removed).
 * Whatever goes wrong here (Google down, token revoked, no connection) never stops a call or a booking: the booking is saved and the team told, as before.
 */
import {
  checkSlot, createGoogleEvent, deleteGoogleEvent, freshAccessToken, GoogleCalendarError, googleFreeBusy, mergeBusy, suggestSlots,
  type BusyPeriod, type GoogleClient, type SlotCheck, type WorkSettings,
} from "@voiceai/providers";
import { loadOrgCalendar, saveRefreshedTokens, setBookingCalendarFailed, setBookingEvent, setCalendarHealth, type Db, type OrgCalendar } from "@voiceai/db";
import type { Availability } from "./booking";

export const googleClientFromEnv = (env: (k: string) => string | undefined): GoogleClient | null => {
  const clientId = env("GOOGLE_CLIENT_ID"), clientSecret = env("GOOGLE_CLIENT_SECRET");
  return clientId && clientSecret ? { clientId, clientSecret, redirectUri: env("GOOGLE_REDIRECT_URI") ?? "" } : null;
};

const HORIZON_DAYS = 21;
const STALE_MS = 60_000;
const toWork = (c: OrgCalendar): WorkSettings => ({ workStart: c.settings.workStart, workEnd: c.settings.workEnd, days: c.settings.days, slotMinutes: c.settings.slotMinutes });

/** A usable access token for the organisation, refreshed and saved when needed. Marks the connection when Google refuses it. */
async function token(db: Db, orgId: string, google: GoogleClient, cal: OrgCalendar, now = Date.now()): Promise<string> {
  try {
    const t = await freshAccessToken(google, cal.tokens, now);
    if (t.refreshed) { cal.tokens = { ...cal.tokens, accessToken: t.accessToken, expiresAt: t.expiresAt }; await saveRefreshedTokens(db, orgId, cal.tokens); }
    return t.accessToken;
  } catch (e) {
    if (e instanceof GoogleCalendarError) await setCalendarHealth(db, orgId, e.reconnect ? "needs_reconnect" : "error", e.message).catch(() => {});
    throw e;
  }
}

export class OrgAvailability implements Availability {
  private busy: BusyPeriod[] = [];
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  constructor(private readonly db: Db, private readonly orgId: string, private readonly google: GoogleClient, private readonly cal: OrgCalendar, private readonly now: () => Date = () => new Date(), private readonly f: typeof fetch = fetch) {}

  get settings(): WorkSettings { return toWork(this.cal); }

  /** Reads the busy times of the next three weeks. Safe to call again: overlapping calls share one request. */
  load(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        const at = await token(this.db, this.orgId, this.google, this.cal, this.now().getTime());
        const from = this.now();
        this.busy = mergeBusy(await googleFreeBusy(at, this.cal.settings.calendarId, from, new Date(from.getTime() + HORIZON_DAYS * 86_400_000), this.f));
        this.loadedAt = this.now().getTime();
        if (this.cal.status !== "ok") await setCalendarHealth(this.db, this.orgId, "ok", null).catch(() => {});
      } catch (e) {
        // Busy times are unknown: working hours are still enforced, and the booking is never blocked by Google being unreachable.
        if (e instanceof GoogleCalendarError) await setCalendarHealth(this.db, this.orgId, e.reconnect ? "needs_reconnect" : "error", e.message).catch(() => {});
        console.error(`[calendar ${this.orgId.slice(0, 8)}] free/busy not loaded: ${e instanceof Error ? e.message : e}`);
      } finally { this.loading = null; }
    })();
    return this.loading;
  }

  private refreshIfStale() { if (this.now().getTime() - this.loadedAt > STALE_MS && !this.loading) void this.load(); }

  check(at: Date): SlotCheck { this.refreshIfStale(); return checkSlot(at, this.settings, this.busy, this.now()); }
  suggest(from: Date, count: number): Date[] { this.refreshIfStale(); return suggestSlots(from, this.settings, this.busy, this.now(), count); }

  /** A booking just made in this call is busy straight away, for the rest of the call. */
  hold(start: Date) { this.busy = mergeBusy([...this.busy, { start, end: new Date(start.getTime() + this.settings.slotMinutes * 60_000) }]); }
}

/** Starts loading the organisation's calendar in the background. Returns null when none is connected (or Google is not set up on this server). */
export async function openAvailability(db: Db, orgId: string, google: GoogleClient | null): Promise<OrgAvailability | null> {
  if (!google) return null;
  const cal = await loadOrgCalendar(db, orgId).catch(() => null);
  if (!cal) return null;
  const a = new OrgAvailability(db, orgId, google, cal);
  void a.load();
  return a;
}

export interface BookedEvent {
  bookingId: string;
  name: string;
  at: Date;
  language: string;
  phone?: string | null;
  email?: string | null;
  /** Events of bookings this one replaced in the same call: removed from the calendar. */
  cancelledEventIds: string[];
}

/**
 * Puts a saved booking in the calendar. The event id comes from the booking id, so a retry can never create a second event. Returns the event's link
 * (for the team e-mail) or null when nothing was created. Never throws: a failure is written on the booking.
 */
export async function syncBookingToCalendar(db: Db, orgId: string, google: GoogleClient | null, b: BookedEvent, availability?: OrgAvailability | null, f: typeof fetch = fetch): Promise<{ link: string | null; clash: boolean } | null> {
  if (!google) return null;
  try {
    const cal = await loadOrgCalendar(db, orgId);
    if (!cal) return null; // not connected: nothing to do, and no mark on the booking
    const at = await token(db, orgId, google, cal);
    for (const id of b.cancelledEventIds) await deleteGoogleEvent(at, cal.settings.calendarId, id, f).catch((e) => console.error(`[calendar] could not remove the replaced event: ${e instanceof Error ? e.message : e}`));
    const end = new Date(b.at.getTime() + cal.settings.slotMinutes * 60_000);
    // One last live look: another call may have taken this slot a moment ago. The booking still goes in (the caller was told yes), marked for the team.
    let clash = false;
    try { clash = (await googleFreeBusy(at, cal.settings.calendarId, b.at, end, f)).length > 0; } catch { /* the event is still created */ }
    const when = b.at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
    const ev = await createGoogleEvent(at, cal.settings.calendarId, {
      id: b.bookingId.replace(/-/g, ""),
      title: `Callback: ${b.name}${clash ? " (check: overlaps another event)" : ""}`,
      description: [`Booked by the Bizfy AI voice assistant for ${when} (India time).`, `Caller: ${b.name}`, b.phone ? `Phone: ${b.phone}` : "", `Language: ${b.language}`, clash ? "Warning: this overlaps another event in the calendar." : ""].filter(Boolean).join("\n"),
      start: b.at, end,
      attendeeEmail: cal.settings.inviteCaller ? b.email ?? null : null,
      reminderMinutes: 15,
    }, f);
    await setBookingEvent(db, orgId, b.bookingId, { eventId: ev.id, link: ev.link });
    availability?.hold(b.at);
    return { link: ev.link, clash };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    console.error(`[calendar ${orgId.slice(0, 8)}] booking ${b.bookingId.slice(0, 8)} not added to the calendar: ${why}`);
    await setBookingCalendarFailed(db, orgId, b.bookingId, why).catch(() => {});
    return null;
  }
}

