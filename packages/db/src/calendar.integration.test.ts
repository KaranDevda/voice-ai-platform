import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_PERMISSIONS, type AuthUser } from "@voiceai/auth";
import { createDb, withOrg } from "./client";
import { getCalendarStatus, loadOrgCalendar, queueBookingReminders, removeCalendarConnection, reminderText, saveCalendarConnection, saveRefreshedTokens, setBookingEvent } from "./calendar";
import { saveCallBooking } from "./call-bookings";
import { callBookings, calendarConnections, leads, organizations, smsMessages, users } from "./schema";

// Owner connection seeds data; TEST_APP_DATABASE_URL is a NON-owner role so row-level security really applies.
const ownerUrl = process.env.TEST_DATABASE_URL;
const appUrl = process.env.TEST_APP_DATABASE_URL;

describe.skipIf(!ownerUrl || !appUrl)("google calendar storage", () => {
  const owner = createDb(ownerUrl ?? "");
  const app = createDb(appUrl ?? "");
  const ids = {} as Record<string, string>;
  const admin = (orgId: string, id: string): AuthUser => ({ id, orgId, teamIds: [], permissions: ROLE_PERMISSIONS.org_admin });
  const tokens = { accessToken: "ya29.access-secret", refreshToken: "1//refresh-secret", expiresAt: Date.now() + 3600_000 };
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);

  beforeAll(async () => {
    process.env.SECRETS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const [o1, o2] = await owner.db.insert(organizations).values([{ name: "CalOrg1" }, { name: "CalOrg2" }]).returning();
    const [u1, u2] = await owner.db.insert(users).values([
      { orgId: o1!.id, email: `c1-${Date.now()}@x.io`, passwordHash: "x" },
      { orgId: o2!.id, email: `c2-${Date.now()}@x.io`, passwordHash: "x" },
    ]).returning();
    const [l1, l2] = await owner.db.insert(leads).values([
      { orgId: o1!.id, phoneE164: "+919810000001", name: "Asha" },
      { orgId: o1!.id, phoneE164: "+919810000002", name: "Dnd Person", dndFlag: true },
    ]).returning();
    Object.assign(ids, { o1: o1!.id, o2: o2!.id, u1: u1!.id, u2: u2!.id, l1: l1!.id, l2: l2!.id });
  });
  afterAll(async () => { await owner.pool.end(); await app.pool.end(); });

  it("stores the Google sign-in encrypted and reads it back", async () => {
    await saveCalendarConnection(app.db, admin(ids.o1!, ids.u1!), { ...tokens, email: "desk@example.com" });
    const [raw] = await owner.db.select({ enc: calendarConnections.credentialsEnc }).from(calendarConnections).where(eq(calendarConnections.orgId, ids.o1!));
    expect(raw!.enc).not.toContain("refresh-secret");
    expect(raw!.enc).not.toContain("access-secret");
    const loaded = await loadOrgCalendar(app.db, ids.o1!);
    expect(loaded?.tokens.refreshToken).toBe(tokens.refreshToken);
    expect(loaded?.email).toBe("desk@example.com");
    expect(loaded?.settings.slotMinutes).toBe(30);
    expect(await getCalendarStatus(app.db, admin(ids.o1!, ids.u1!))).toMatchObject({ connected: true, email: "desk@example.com", status: "ok" });
  });

  it("another organisation cannot see or remove it", async () => {
    expect(await getCalendarStatus(app.db, admin(ids.o2!, ids.u2!))).toMatchObject({ connected: false });
    expect(await loadOrgCalendar(app.db, ids.o2!)).toBeNull();
    expect((await removeCalendarConnection(app.db, admin(ids.o2!, ids.u2!))).refreshToken).toBeNull();
    expect((await getCalendarStatus(app.db, admin(ids.o1!, ids.u1!))).connected).toBe(true);
  });

  it("only someone who may change settings can connect", async () => {
    const agent: AuthUser = { id: ids.u1!, orgId: ids.o1!, teamIds: [], permissions: ROLE_PERMISSIONS.agent };
    await expect(saveCalendarConnection(app.db, agent, { ...tokens, email: null })).rejects.toThrow();
  });

  it("saves refreshed tokens", async () => {
    await saveRefreshedTokens(app.db, ids.o1!, { ...tokens, accessToken: "ya29.new", expiresAt: 5 });
    expect((await loadOrgCalendar(app.db, ids.o1!))?.tokens.accessToken).toBe("ya29.new");
  });

  it("cancelling a booking in the same call returns its calendar event to delete", async () => {
    const callId = crypto.randomUUID();
    const first = await saveCallBooking(app.db, ids.o1!, { callerName: "Asha", scheduledFor: inMinutes(600), language: "en", leadId: ids.l1, callId });
    await setBookingEvent(app.db, ids.o1!, first.id, { eventId: "evt123", link: "https://calendar.google.com/x" });
    const second = await saveCallBooking(app.db, ids.o1!, { callerName: "Asha", scheduledFor: inMinutes(700), language: "en", leadId: ids.l1, callId, replacesEarlier: true });
    expect(second.cancelledEventIds).toEqual(["evt123"]);
    const rows = await withOrg(app.db, ids.o1!, (tx) => tx.select({ id: callBookings.id, status: callBookings.status, cal: callBookings.calendarStatus }).from(callBookings).where(eq(callBookings.callId, callId)));
    expect(rows.find((r) => r.id === first.id)).toMatchObject({ status: "cancelled", cal: "cancelled" });
  });

  describe("reminders", () => {
    const setReminder = (on: boolean) => owner.db.update(organizations).set({ settingsJson: { calendar: { reminder: on, reminderMinutes: 60 } } }).where(eq(organizations.id, ids.o1!));
    const texts = () => owner.db.select({ body: smsMessages.body, leadId: smsMessages.leadId }).from(smsMessages).where(eq(smsMessages.orgId, ids.o1!));

    it("sends nothing while the setting is off", async () => {
      await saveCallBooking(app.db, ids.o1!, { callerName: "Off Case", scheduledFor: inMinutes(30), language: "en", leadId: ids.l1 });
      await setReminder(false);
      expect(await queueBookingReminders(app.db)).toBe(0);
    });

    it("queues one text per due booking, once, and never to Do Not Disturb", async () => {
      await owner.db.execute(sql`delete from call_bookings where org_id = ${ids.o1!}`);
      await saveCallBooking(app.db, ids.o1!, { callerName: "Asha Rao", scheduledFor: inMinutes(30), language: "en", leadId: ids.l1 });
      await saveCallBooking(app.db, ids.o1!, { callerName: "Far Away", scheduledFor: inMinutes(60 * 24), language: "en", leadId: ids.l1 });
      await saveCallBooking(app.db, ids.o1!, { callerName: "Dnd Person", scheduledFor: inMinutes(30), language: "en", leadId: ids.l2 });
      await setReminder(true);
      expect(await queueBookingReminders(app.db)).toBe(1);
      expect(await queueBookingReminders(app.db)).toBe(0);
      const sent = await texts();
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toContain("Asha");
      expect(sent[0]!.leadId).toBe(ids.l1);
    });
  });

  it("writes the reminder in the caller's language", () => {
    const at = new Date("2026-11-25T04:30:00Z"); // 10:00 India time
    expect(reminderText({ callerName: "Asha Rao", scheduledFor: at, language: "en" })).toContain("10:00 AM");
    expect(reminderText({ callerName: "Asha Rao", scheduledFor: at, language: "hi" })).toContain("नमस्ते Asha");
    expect(reminderText({ callerName: "Asha Rao", scheduledFor: at, language: "hinglish" })).toContain("reminder");
  });

  it("disconnecting returns the token to revoke and removes the row", async () => {
    const r = await removeCalendarConnection(app.db, admin(ids.o1!, ids.u1!));
    expect(r.refreshToken).toBe(tokens.refreshToken);
    expect((await getCalendarStatus(app.db, admin(ids.o1!, ids.u1!))).connected).toBe(false);
  });
});
