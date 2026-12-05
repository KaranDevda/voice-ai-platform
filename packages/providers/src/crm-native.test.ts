import { describe, expect, it } from "vitest";
import { noteFor, sendToCrm, type CrmProvider } from "./crm-native";

const pub = async () => ["93.184.216.34"];
const lead = { name: "Priya Shah", phone: "+919812345678", email: "p@x.com" };
const analyzed = { event: "call.analyzed", data: { summary: "Wants a demo", sentiment: "positive", next_action: "Call Monday", direction: "outbound" } };

function fake(routes: Array<[RegExp, unknown, number?]>) {
  const calls: Array<{ method: string; url: string; body: unknown; auth: string }> = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? "GET", url, body: init.body ? (() => { try { return JSON.parse(String(init.body)); } catch { return String(init.body); } })() : undefined, auth: String((init.headers as Record<string, string>)?.authorization ?? "") });
    const hit = routes.find(([re]) => re.test(`${init.method} ${url}`));
    const status = hit?.[2] ?? (hit ? 200 : 404);
    return new Response(status === 204 ? null : JSON.stringify(hit?.[1] ?? {}), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const run = (provider: CrmProvider, baseUrl: string, f: typeof fetch, event = "call.analyzed", payload: unknown = analyzed, creds = { accessToken: "tok" }) =>
  sendToCrm({ provider, baseUrl, credentials: creds, event, payload, lead }, { fetch: f, resolve: pub });

describe("native CRMs", () => {
  it("writes call text for each event", () => {
    expect(noteFor("call.analyzed", analyzed.data ? analyzed : null)?.body).toContain("Wants a demo");
    expect(noteFor("lead.status_changed", { data: { from: "new", to: "won" } })?.body).toBe("Status changed from new to won.");
    expect(noteFor("lead.created", {})).toBeNull();
  });
  it("HubSpot: finds the contact by phone and adds a note", async () => {
    const { f, calls } = fake([[/POST .*contacts\/search/, { results: [{ id: "77" }] }], [/POST .*objects\/notes/, { id: "n1" }]]);
    const r = await run("hubspot", "https://api.hubapi.com", f);
    expect(r.ok).toBe(true);
    expect(calls[0]!.auth).toBe("Bearer tok");
    expect(calls[1]!.body).toMatchObject({ associations: [{ to: { id: "77" } }] });
  });
  it("HubSpot: creates the contact when it is not found", async () => {
    const { f, calls } = fake([[/POST .*contacts\/search/, { results: [] }], [/POST .*objects\/contacts$/, { id: "88" }], [/POST .*objects\/notes/, {}]]);
    expect((await run("hubspot", "https://api.hubapi.com", f)).ok).toBe(true);
    expect(calls.map((c) => c.method + " " + c.url.split(".com")[1])).toEqual(["POST /crm/v3/objects/contacts/search", "POST /crm/v3/objects/contacts", "POST /crm/v3/objects/notes"]);
  });
  it("Salesforce: escapes the phone in the query and logs a completed task", async () => {
    const { f, calls } = fake([[/GET .*query/, { records: [{ Id: "003X" }] }], [/POST .*sobjects\/Task/, {}]]);
    const r = await sendToCrm({ provider: "salesforce", baseUrl: "https://a.my.salesforce.com", credentials: { accessToken: "t" }, event: "call.analyzed", payload: analyzed, lead: { ...lead, phone: "+91'; DROP" } }, { fetch: f, resolve: pub });
    expect(r.ok).toBe(true);
    expect(decodeURIComponent(calls[0]!.url)).toContain("\\'");
    expect(calls[1]!.body).toMatchObject({ WhoId: "003X", Status: "Completed" });
  });
  it("Zoho uses its own auth header and treats 204 as not found", async () => {
    const { f, calls } = fake([[/GET .*Contacts\/search/, {}, 204], [/POST .*\/Contacts$/, { data: [{ details: { id: "z1" } }] }], [/POST .*\/Notes/, {}]]);
    expect((await run("zoho", "https://www.zohoapis.in", f)).ok).toBe(true);
    expect(calls[0]!.auth).toBe("Zoho-oauthtoken tok");
    expect(calls[2]!.body).toMatchObject({ data: [{ Parent_Id: { id: "z1" } }] });
  });
  it("Dynamics logs a phone call on the contact", async () => {
    const { f, calls } = fake([[/GET .*contacts\?/, { value: [{ contactid: "c-1" }] }], [/POST .*phonecalls/, {}]]);
    expect((await run("dynamics", "https://org.crm.dynamics.com", f)).ok).toBe(true);
    expect(calls[1]!.body).toMatchObject({ "regardingobjectid_contact_phonecall@odata.bind": "/contacts(c-1)" });
  });
  it("refreshes the access token when refresh details are saved", async () => {
    const { f, calls } = fake([[/POST https:\/\/login\.x\.com\/token/, { access_token: "fresh" }], [/GET .*query/, { records: [{ Id: "1" }] }], [/POST .*Task/, {}]]);
    const r = await run("salesforce", "https://a.my.salesforce.com", f, "call.analyzed", analyzed, { refreshToken: "r", clientId: "c", clientSecret: "s", tokenUrl: "https://login.x.com/token" } as never);
    expect(r.ok).toBe(true);
    expect(calls[1]!.auth).toBe("Bearer fresh");
  });
  it("reports CRM errors and refuses private addresses", async () => {
    const { f } = fake([[/POST .*search/, { message: "bad" }, 401]]);
    const bad = await run("hubspot", "https://api.hubapi.com", f);
    expect(bad).toMatchObject({ ok: false, status: 401 });
    expect((await sendToCrm({ provider: "hubspot", baseUrl: "https://10.0.0.1", credentials: { accessToken: "t" }, event: "ping", payload: {}, lead }, { fetch: f })).ok).toBe(false);
  });
  it("skips quietly when there is no phone to match, and answers a ping", async () => {
    const { f, calls } = fake([[/GET .*contacts\?limit=1/, {}]]);
    expect((await sendToCrm({ provider: "hubspot", baseUrl: "https://api.hubapi.com", credentials: { accessToken: "t" }, event: "call.completed", payload: {}, lead: { name: null, phone: null, email: null } }, { fetch: f, resolve: pub })).ok).toBe(true);
    expect(calls).toHaveLength(0);
    expect((await run("hubspot", "https://api.hubapi.com", f, "ping", {})).ok).toBe(true);
  });
});
