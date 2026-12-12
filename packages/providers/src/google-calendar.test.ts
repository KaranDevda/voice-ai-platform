import { describe, expect, it } from "vitest";
import { createGoogleEvent, deleteGoogleEvent, exchangeGoogleCode, freshAccessToken, googleAuthUrl, googleFreeBusy, GoogleCalendarError, moveGoogleEvent } from "./google-calendar";

// Google itself is replaced by a recorded fake: these tests prove OUR requests and OUR handling of Google's answers, not Google's behaviour.
type Call = { url: string; method: string; body: string; auth: string | null };
function fake(answers: Array<{ status: number; json?: unknown }>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), method: String(init.method ?? "GET"), body: String(init.body ?? ""), auth: new Headers(init.headers).get("authorization") });
    const a = answers.shift() ?? { status: 500 };
    return new Response(a.status === 204 ? null : JSON.stringify(a.json ?? {}), { status: a.status });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const client = (f?: typeof fetch) => ({ clientId: "cid", clientSecret: "sec", redirectUri: "https://app.test/api/calendar/callback", fetch: f });
const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.y`;

describe("sign-in", () => {
  it("builds a consent URL that asks for offline access and only the calendar scopes", () => {
    const u = new URL(googleAuthUrl(client(), "STATE1"));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("STATE1");
    expect(u.searchParams.get("scope")).toContain("calendar.events");
    expect(u.searchParams.get("scope")).not.toContain("auth/calendar ");
  });
  it("exchanges the code and reads the account e-mail", async () => {
    const { f, calls } = fake([{ status: 200, json: { access_token: "at", refresh_token: "rt", expires_in: 3600, id_token: idToken("boss@example.com") } }]);
    const t = await exchangeGoogleCode(client(f), "CODE", 1_000);
    expect(t).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 1_000 + 3_600_000, email: "boss@example.com" });
    expect(calls[0]!.url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0]!.body).toContain("grant_type=authorization_code");
  });
  it("refuses a sign-in with no refresh token (it would die in an hour) and tells how to fix it", async () => {
    const { f } = fake([{ status: 200, json: { access_token: "at", expires_in: 3600 } }]);
    await expect(exchangeGoogleCode(client(f), "CODE")).rejects.toMatchObject({ reconnect: true });
  });
  it("reuses a token with more than a minute left and refreshes otherwise", async () => {
    const { f, calls } = fake([{ status: 200, json: { access_token: "new", expires_in: 3600 } }]);
    expect(await freshAccessToken(client(f), { accessToken: "old", refreshToken: "rt", expiresAt: 500_000 }, 100_000)).toMatchObject({ accessToken: "old", refreshed: false });
    expect(calls).toHaveLength(0);
    expect(await freshAccessToken(client(f), { accessToken: "old", refreshToken: "rt", expiresAt: 130_000 }, 100_000)).toMatchObject({ accessToken: "new", refreshed: true });
    expect(calls[0]!.body).toContain("grant_type=refresh_token");
  });
  it("says to reconnect when Google no longer accepts the refresh token", async () => {
    const { f } = fake([{ status: 400, json: { error: "invalid_grant" } }]);
    await expect(freshAccessToken(client(f), { accessToken: "", refreshToken: "rt", expiresAt: 0 })).rejects.toMatchObject({ reconnect: true });
  });
});

describe("free/busy", () => {
  it("asks for one calendar and returns its busy periods as dates", async () => {
    const { f, calls } = fake([{ status: 200, json: { calendars: { primary: { busy: [{ start: "2026-12-14T05:30:00Z", end: "2026-12-14T06:30:00Z" }] } } } }]);
    const busy = await googleFreeBusy("tok", "primary", new Date("2026-12-14T00:00:00Z"), new Date("2026-12-15T00:00:00Z"), f);
    expect(busy).toEqual([{ start: new Date("2026-12-14T05:30:00Z"), end: new Date("2026-12-14T06:30:00Z") }]);
    expect(calls[0]!.url).toBe("https://www.googleapis.com/calendar/v3/freeBusy");
    expect(calls[0]!.auth).toBe("Bearer tok");
    expect(JSON.parse(calls[0]!.body).items).toEqual([{ id: "primary" }]);
  });
  it("fails clearly when the calendar cannot be read", async () => {
    const { f } = fake([{ status: 200, json: { calendars: { primary: { errors: [{ reason: "notFound" }] } } } }]);
    await expect(googleFreeBusy("tok", "primary", new Date(), new Date(), f)).rejects.toBeInstanceOf(GoogleCalendarError);
  });
});

describe("events", () => {
  const ev = { id: "abc123", title: "Callback: Karan", description: "desc", start: new Date("2026-12-14T07:30:00Z"), end: new Date("2026-12-14T08:00:00Z") };
  it("creates an event in India time with our own id, and invites the caller only when their e-mail is known", async () => {
    const a = fake([{ status: 200, json: { id: "abc123", htmlLink: "https://cal/x" } }]);
    expect(await createGoogleEvent("tok", "primary", ev, a.f)).toEqual({ id: "abc123", link: "https://cal/x" });
    const sent = JSON.parse(a.calls[0]!.body);
    expect(sent.id).toBe("abc123");
    expect(sent.start.timeZone).toBe("Asia/Kolkata");
    expect(sent.attendees).toBeUndefined();
    expect(a.calls[0]!.url).toContain("sendUpdates=none");
    const b = fake([{ status: 200, json: { id: "abc123" } }]);
    await createGoogleEvent("tok", "primary", { ...ev, attendeeEmail: "caller@example.com" }, b.f);
    expect(JSON.parse(b.calls[0]!.body).attendees).toEqual([{ email: "caller@example.com" }]);
    expect(b.calls[0]!.url).toContain("sendUpdates=all");
  });
  it("is safe to retry: a 409 for the same id returns the existing event", async () => {
    const a = fake([{ status: 409, json: {} }, { status: 200, json: { id: "abc123", htmlLink: "https://cal/x", status: "confirmed" } }]);
    expect(await createGoogleEvent("tok", "primary", ev, a.f)).toEqual({ id: "abc123", link: "https://cal/x" });
    expect(a.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
  });
  it("brings back a cancelled event with the same id instead of failing", async () => {
    const a = fake([{ status: 409 }, { status: 200, json: { id: "abc123", status: "cancelled" } }, { status: 200, json: { id: "abc123", htmlLink: "https://cal/y" } }]);
    expect(await createGoogleEvent("tok", "primary", ev, a.f)).toEqual({ id: "abc123", link: "https://cal/y" });
    expect(a.calls.map((c) => c.method)).toEqual(["POST", "GET", "PUT"]);
  });
  it("moves and deletes events; deleting one that is already gone is fine", async () => {
    const a = fake([{ status: 200 }, { status: 204 }, { status: 410 }, { status: 404 }]);
    await moveGoogleEvent("tok", "primary", "abc123", ev.start, ev.end, a.f);
    await deleteGoogleEvent("tok", "primary", "abc123", a.f);
    await deleteGoogleEvent("tok", "primary", "abc123", a.f);
    await deleteGoogleEvent("tok", "primary", "abc123", a.f);
    expect(a.calls.map((c) => c.method)).toEqual(["PATCH", "DELETE", "DELETE", "DELETE"]);
  });
  it("reports a failure with a readable message (and asks to reconnect on 401)", async () => {
    const a = fake([{ status: 401, json: { error: { message: "Invalid Credentials" } } }]);
    await expect(createGoogleEvent("tok", "primary", ev, a.f)).rejects.toMatchObject({ status: 401, reconnect: true });
  });
});
