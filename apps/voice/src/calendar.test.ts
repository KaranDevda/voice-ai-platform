import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  loadOrgCalendar: vi.fn(),
  saveRefreshedTokens: vi.fn(async () => undefined),
  setBookingCalendarFailed: vi.fn(async () => undefined),
  setBookingEvent: vi.fn(async () => undefined),
  setCalendarHealth: vi.fn(async () => undefined),
}));
vi.mock("@voiceai/db", () => db);

import type { OrgCalendar } from "@voiceai/db";
import { googleClientFromEnv, OrgAvailability, openAvailability, syncBookingToCalendar } from "./calendar";

const google = { clientId: "id", clientSecret: "secret", redirectUri: "https://app.example/cb" };
const NOW = new Date("2026-11-24T04:30:00Z"); // Tue 24 Nov 2026, 10:00 India time
const cal = (): OrgCalendar => ({
  tokens: { accessToken: "tok", refreshToken: "ref", expiresAt: Date.now() + 3_600_000 },
  email: "desk@example.com",
  status: "ok" as const,
  settings: { workStart: "10:00", workEnd: "18:00", days: [1, 2, 3, 4, 5, 6], slotMinutes: 30, calendarId: "primary", inviteCaller: true, reminder: false, reminderMinutes: 60 },
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const dbArg = {} as never;
/** Google's free/busy answer with one busy block 13:00-14:00 India time. */
const busyReply = () => json({ calendars: { primary: { busy: [{ start: "2026-11-24T07:30:00Z", end: "2026-11-24T08:30:00Z" }] } } });

beforeEach(() => { vi.clearAllMocks(); vi.spyOn(console, "error").mockImplementation(() => undefined); });

describe("googleClientFromEnv", () => {
  it("needs both the id and the secret", () => {
    expect(googleClientFromEnv(() => undefined)).toBeNull();
    expect(googleClientFromEnv((k) => (k === "GOOGLE_CLIENT_ID" ? "a" : undefined))).toBeNull();
    expect(googleClientFromEnv((k) => ({ GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b" })[k])).toMatchObject({ clientId: "a", clientSecret: "b" });
  });
});

describe("openAvailability", () => {
  it("is null when Google is not set up or no calendar is connected", async () => {
    expect(await openAvailability(dbArg, "o", null)).toBeNull();
    db.loadOrgCalendar.mockResolvedValueOnce(null);
    expect(await openAvailability(dbArg, "o", google)).toBeNull();
  });
});

describe("OrgAvailability", () => {
  it("answers from the loaded busy times", async () => {
    const f = vi.fn(async () => busyReply());
    const a = new OrgAvailability(dbArg, "o", google, cal(), () => NOW, f as never);
    await a.load();
    expect(a.check(new Date("2026-11-24T07:30:00Z"))).toMatchObject({ ok: false, reason: "busy" });
    expect(a.check(new Date("2026-11-24T09:30:00Z")).ok).toBe(true);
    expect(a.check(new Date("2026-11-24T16:30:00Z"))).toMatchObject({ ok: false, reason: "closed" });
  });

  it("fails open: when Google cannot be reached, working hours still apply but nothing is blocked as busy", async () => {
    const f = vi.fn(async () => { throw new Error("network down"); });
    const a = new OrgAvailability(dbArg, "o", google, cal(), () => NOW, f as never);
    await a.load();
    expect(a.check(new Date("2026-11-24T07:30:00Z")).ok).toBe(true);
    expect(a.check(new Date("2026-11-24T16:30:00Z"))).toMatchObject({ ok: false, reason: "closed" });
  });

  it("marks the connection when Google says the sign-in was revoked", async () => {
    const f = vi.fn(async () => json({ error: { message: "Invalid Credentials" } }, 401));
    const a = new OrgAvailability(dbArg, "o", google, cal(), () => NOW, f as never);
    await a.load();
    expect(db.setCalendarHealth).toHaveBeenCalledWith(dbArg, "o", expect.stringMatching(/needs_reconnect|error/), expect.any(String));
  });

  it("holds a slot for the rest of the call once it is booked", async () => {
    const a = new OrgAvailability(dbArg, "o", google, cal(), () => NOW, (async () => json({ calendars: { primary: { busy: [] } } })) as never);
    await a.load();
    const at = new Date("2026-11-24T09:30:00Z");
    expect(a.check(at).ok).toBe(true);
    a.hold(at);
    expect(a.check(at)).toMatchObject({ ok: false, reason: "busy" });
  });

  it("suggests the next free times", async () => {
    const a = new OrgAvailability(dbArg, "o", google, cal(), () => NOW, (async () => busyReply()) as never);
    await a.load();
    const out = a.suggest(new Date("2026-11-24T07:30:00Z"), 2);
    expect(out).toHaveLength(2);
    expect(out[0]!.getTime()).toBeGreaterThanOrEqual(new Date("2026-11-24T08:30:00Z").getTime());
  });
});

describe("syncBookingToCalendar", () => {
  const booking = { bookingId: "11111111-2222-3333-4444-555555555555", name: "Asha Rao", at: new Date("2026-11-24T09:30:00Z"), language: "en", phone: "+919800000001", email: "asha@example.com", cancelledEventIds: [] as string[] };
  const calls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => `${(c[1] as RequestInit | undefined)?.method ?? "GET"} ${String(c[0])}`);

  it("does nothing when Google is not set up or no calendar is connected", async () => {
    expect(await syncBookingToCalendar(dbArg, "o", null, booking)).toBeNull();
    db.loadOrgCalendar.mockResolvedValueOnce(null);
    expect(await syncBookingToCalendar(dbArg, "o", google, booking)).toBeNull();
    expect(db.setBookingCalendarFailed).not.toHaveBeenCalled();
  });

  it("creates the event with the booking id, invites the caller and saves the link", async () => {
    db.loadOrgCalendar.mockResolvedValueOnce(cal());
    const bodies: unknown[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("freeBusy")) return json({ calendars: { primary: { busy: [] } } });
      bodies.push(JSON.parse(String(init?.body)));
      return json({ id: "11111111222233334444555555555555", htmlLink: "https://calendar.google.com/event?eid=x" });
    });
    const r = await syncBookingToCalendar(dbArg, "o", google, booking, null, f as never);
    expect(r).toEqual({ link: "https://calendar.google.com/event?eid=x", clash: false });
    expect(bodies[0]).toMatchObject({ id: "11111111222233334444555555555555", summary: expect.stringContaining("Asha Rao"), attendees: [{ email: "asha@example.com" }] });
    expect(db.setBookingEvent).toHaveBeenCalledWith(dbArg, "o", booking.bookingId, { eventId: "11111111222233334444555555555555", link: "https://calendar.google.com/event?eid=x" });
  });

  it("does not invite the caller when the organisation turned that off", async () => {
    const c = cal(); c.settings.inviteCaller = false;
    db.loadOrgCalendar.mockResolvedValueOnce(c);
    const bodies: Record<string, unknown>[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("freeBusy")) return json({ calendars: { primary: { busy: [] } } });
      bodies.push(JSON.parse(String(init?.body)));
      return json({ id: "x", htmlLink: null });
    });
    await syncBookingToCalendar(dbArg, "o", google, booking, null, f as never);
    expect(bodies[0]!.attendees).toBeUndefined();
  });

  it("still creates the event when the slot was taken a moment ago, and marks it for the team", async () => {
    db.loadOrgCalendar.mockResolvedValueOnce(cal());
    const f = vi.fn(async (url: string) => (String(url).includes("freeBusy") ? json({ calendars: { primary: { busy: [{ start: "2026-11-24T09:30:00Z", end: "2026-11-24T10:00:00Z" }] } } }) : json({ id: "e1", htmlLink: null })));
    const r = await syncBookingToCalendar(dbArg, "o", google, booking, null, f as never);
    expect(r?.clash).toBe(true);
    expect(db.setBookingEvent).toHaveBeenCalled();
  });

  it("removes the event of the booking this one replaced", async () => {
    db.loadOrgCalendar.mockResolvedValueOnce(cal());
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return String(url).includes("freeBusy") ? json({ calendars: { primary: { busy: [] } } }) : json({ id: "e2", htmlLink: null });
    });
    await syncBookingToCalendar(dbArg, "o", google, { ...booking, cancelledEventIds: ["old1"] }, null, f as never);
    expect(calls(f).some((c) => c.startsWith("DELETE") && c.includes("old1"))).toBe(true);
  });

  it("never throws: a Google error is written on the booking", async () => {
    db.loadOrgCalendar.mockResolvedValueOnce(cal());
    const f = vi.fn(async () => json({ error: { message: "Backend Error" } }, 500));
    const r = await syncBookingToCalendar(dbArg, "o", google, booking, null, f as never);
    expect(r).toBeNull();
    expect(db.setBookingCalendarFailed).toHaveBeenCalledWith(dbArg, "o", booking.bookingId, expect.any(String));
    expect(db.setBookingEvent).not.toHaveBeenCalled();
  });

  it("never throws when even loading the connection fails", async () => {
    db.loadOrgCalendar.mockRejectedValueOnce(new Error("db down"));
    await expect(syncBookingToCalendar(dbArg, "o", google, booking)).resolves.toBeNull();
  });
});
