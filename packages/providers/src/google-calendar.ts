/**
 * Google Calendar for AI bookings. Every address is a fixed Google address (nothing the user types is ever fetched), so there is no
 * server-side request forgery risk. Needs a Google Cloud OAuth client (Web application) with the Calendar API turned on: see docs/CALENDAR.md.
 *
 * Scopes are the smallest that do the job: create/change/delete events the app made, and read free/busy. The refresh token is stored
 * encrypted and never sent to a browser.
 */
import type { BusyPeriod } from "./calendar-slots";

export const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.freebusy"] as const;
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/calendar/v3";

export interface GoogleClient { clientId: string; clientSecret: string; redirectUri: string; fetch?: typeof fetch }
export interface GoogleTokens { accessToken: string; refreshToken: string; expiresAt: number; email: string | null }
export class GoogleCalendarError extends Error {
  constructor(public status: number | null, message: string, public reconnect = false) { super(message); }
}

export function googleAuthUrl(c: Pick<GoogleClient, "clientId" | "redirectUri">, state: string): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: c.clientId, redirect_uri: c.redirectUri, response_type: "code", scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
  }).toString();
  return u.toString();
}

const emailFromIdToken = (idToken?: string): string | null => {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split(".")[1]!, "base64url").toString("utf8")) as { email?: string };
    return typeof payload.email === "string" ? payload.email : null;
  } catch { return null; }
};

async function tokenRequest(c: GoogleClient, body: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string; error?: string; error_description?: string; status: number }> {
  const f = c.fetch ?? fetch;
  const res = await f(TOKEN_URL, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...body }),
  });
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ...(j as object), status: res.status } as never;
}

/** Turns the one-time code Google sent back into tokens. A refresh token is required: without it the connection would die in an hour. */
export async function exchangeGoogleCode(c: GoogleClient, code: string, now = Date.now()): Promise<GoogleTokens> {
  const j = await tokenRequest(c, { code, redirect_uri: c.redirectUri, grant_type: "authorization_code" });
  if (!j.access_token) throw new GoogleCalendarError(j.status, `Google did not accept the sign-in (${j.error ?? j.status}${j.error_description ? `: ${j.error_description}` : ""})`);
  if (!j.refresh_token) throw new GoogleCalendarError(j.status, "Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.", true);
  return { accessToken: j.access_token, refreshToken: j.refresh_token, expiresAt: now + (j.expires_in ?? 3600) * 1000, email: emailFromIdToken(j.id_token) };
}

/** A usable access token: the saved one while it has more than a minute left, otherwise a fresh one from the refresh token. */
export async function freshAccessToken(c: GoogleClient, t: Pick<GoogleTokens, "accessToken" | "refreshToken" | "expiresAt">, now = Date.now()): Promise<{ accessToken: string; expiresAt: number; refreshed: boolean }> {
  if (t.accessToken && t.expiresAt - now > 60_000) return { accessToken: t.accessToken, expiresAt: t.expiresAt, refreshed: false };
  const j = await tokenRequest(c, { refresh_token: t.refreshToken, grant_type: "refresh_token" });
  if (!j.access_token) {
    // invalid_grant = the person removed the app or the token expired: only reconnecting helps.
    throw new GoogleCalendarError(j.status, `Google Calendar needs to be connected again (${j.error ?? j.status})`, j.error === "invalid_grant" || j.status === 400 || j.status === 401);
  }
  return { accessToken: j.access_token, expiresAt: now + (j.expires_in ?? 3600) * 1000, refreshed: true };
}

export async function revokeGoogleToken(c: Pick<GoogleClient, "fetch">, token: string): Promise<void> {
  await (c.fetch ?? fetch)(REVOKE_URL, { method: "POST", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) }).catch(() => {});
}

async function api<T>(f: typeof fetch, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await f(`${API}${path}`, {
    method, redirect: "manual", signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = {} as T;
  try { data = text ? (JSON.parse(text) as T) : data; } catch { /* not JSON */ }
  return { status: res.status, data };
}
const fail = (r: { status: number; data: unknown }, what: string): never => {
  const msg = (r.data as { error?: { message?: string } } | undefined)?.error?.message ?? "";
  throw new GoogleCalendarError(r.status, `Google Calendar: could not ${what} (${r.status}${msg ? `: ${msg.slice(0, 120)}` : ""})`, r.status === 401);
};

/** Busy periods of a calendar between two instants. */
export async function googleFreeBusy(token: string, calendarId: string, from: Date, to: Date, f: typeof fetch = fetch): Promise<BusyPeriod[]> {
  const r = await api<{ calendars?: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }> }>(
    f, token, "POST", "/freeBusy", { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: calendarId }] });
  if (r.status !== 200) fail(r, "read free/busy");
  const cal = r.data.calendars?.[calendarId];
  if (!cal || cal.errors?.length) throw new GoogleCalendarError(r.status, "Google Calendar: that calendar could not be read (check the calendar address in Settings)");
  return (cal.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
}

export interface NewEvent {
  /** Our booking id without dashes (lowercase hex is a valid Google event id), so a retry can never create a second event. */
  id: string;
  title: string;
  description: string;
  start: Date;
  end: Date;
  /** Caller's e-mail when known: they get a real Google invite. */
  attendeeEmail?: string | null;
  reminderMinutes?: number;
}
export interface CalendarEvent { id: string; link: string | null }

export async function createGoogleEvent(token: string, calendarId: string, e: NewEvent, f: typeof fetch = fetch): Promise<CalendarEvent> {
  const attendees = e.attendeeEmail ? [{ email: e.attendeeEmail }] : undefined;
  const body = {
    id: e.id, summary: e.title, description: e.description,
    start: { dateTime: e.start.toISOString(), timeZone: "Asia/Kolkata" }, end: { dateTime: e.end.toISOString(), timeZone: "Asia/Kolkata" },
    ...(attendees ? { attendees } : {}),
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: e.reminderMinutes ?? 15 }] },
    source: { title: "Bizfy Voice AI", url: "https://github.com/KaranDevda/voice-ai-platform" },
  };
  const q = `/calendars/${encodeURIComponent(calendarId)}/events?sendUpdates=${attendees ? "all" : "none"}`;
  const r = await api<{ id?: string; htmlLink?: string }>(f, token, "POST", q, body);
  if (r.status === 409) { // the same booking was already created (a retry): fetch it instead of failing
    const g = await api<{ id?: string; htmlLink?: string; status?: string }>(f, token, "GET", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(e.id)}`);
    if (g.status === 200 && g.data.id) {
      if (g.data.status === "cancelled") { // a cancelled event keeps its id: bring it back with the new details
        const p = await api<{ id?: string; htmlLink?: string }>(f, token, "PUT", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(e.id)}`, body);
        if (p.status === 200 && p.data.id) return { id: p.data.id, link: p.data.htmlLink ?? null };
      } else return { id: g.data.id, link: g.data.htmlLink ?? null };
    }
  }
  if (r.status !== 200 || !r.data.id) fail(r, "create the event");
  return { id: r.data.id!, link: r.data.htmlLink ?? null };
}

export async function moveGoogleEvent(token: string, calendarId: string, eventId: string, start: Date, end: Date, f: typeof fetch = fetch): Promise<void> {
  const r = await api(f, token, "PATCH", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
    start: { dateTime: start.toISOString(), timeZone: "Asia/Kolkata" }, end: { dateTime: end.toISOString(), timeZone: "Asia/Kolkata" } });
  if (r.status !== 200) fail(r, "move the event");
}

/** Deletes an event. Already gone (404 / 410) counts as success so a retry is safe. */
export async function deleteGoogleEvent(token: string, calendarId: string, eventId: string, f: typeof fetch = fetch): Promise<void> {
  const r = await api(f, token, "DELETE", `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`);
  if (r.status !== 204 && r.status !== 200 && r.status !== 404 && r.status !== 410) fail(r, "delete the event");
}
