import { assertPublicUrl } from "./crm-webhook";

/**
 * Named CRMs (HubSpot, Salesforce, Zoho CRM, Microsoft Dynamics 365). The same events the generic webhook sends are written straight into
 * the CRM: the contact is found by phone number (created if missing) and a note / task / phone call is logged on it.
 * Sign-in: paste an access token (HubSpot: private app token), or give an OAuth refresh token + client id/secret + token URL and a fresh
 * access token is fetched for every delivery. Every address is checked with assertPublicUrl; redirects are never followed.
 */
export const CRM_PROVIDERS = ["hubspot", "salesforce", "zoho", "dynamics"] as const;
export type CrmProvider = (typeof CRM_PROVIDERS)[number];
export const CRM_PROVIDER_LABELS: Record<CrmProvider, string> = { hubspot: "HubSpot", salesforce: "Salesforce", zoho: "Zoho CRM", dynamics: "Microsoft Dynamics 365" };
export const CRM_BASE_HINTS: Record<CrmProvider, string> = {
  hubspot: "https://api.hubapi.com", salesforce: "https://yourcompany.my.salesforce.com", zoho: "https://www.zohoapis.in (or .com / .eu)", dynamics: "https://yourorg.crm.dynamics.com",
};

export interface CrmCredentials { accessToken?: string; refreshToken?: string; clientId?: string; clientSecret?: string; tokenUrl?: string }
export interface NativeJob { provider: CrmProvider; baseUrl: string; credentials: CrmCredentials; event: string; payload: unknown; lead: { name: string | null; phone: string | null; email: string | null } }
export interface NativeResult { ok: boolean; status: number | null; error: string | null }
interface Opts { fetch?: typeof fetch; resolve?: (host: string) => Promise<string[]> }

class CrmHttpError extends Error { constructor(public status: number | null, msg: string) { super(msg); } }

const data = (p: unknown): Record<string, unknown> => ((p as { data?: Record<string, unknown> } | null)?.data ?? {});
const str = (v: unknown) => (v == null ? "" : String(v));

/** The text logged in the CRM for an event, or null when the event needs no note (the contact is still created). */
export function noteFor(event: string, payload: unknown): { title: string; body: string } | null {
  const d = data(payload);
  if (event === "call.completed") return { title: `AI voice call (${str(d.direction) || "call"}, ${str(d.status) || "done"})`, body: `Call ${str(d.status)}; ${str(d.direction)}; ${str(d.duration_s || 0)} seconds; started ${str(d.started_at)}.` };
  if (event === "call.analyzed") return { title: "AI call summary", body: [str(d.summary), d.sentiment ? `Sentiment: ${str(d.sentiment)}` : "", d.intent ? `Intent: ${str(d.intent)}` : "", d.next_action ? `Next step: ${str(d.next_action)}` : ""].filter(Boolean).join("\n") };
  if (event === "lead.status_changed") return { title: "Lead status changed", body: `Status changed from ${str(d.from)} to ${str(d.to)}.` };
  return null;
}

const soql = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const odata = (s: string) => s.replace(/'/g, "''");

async function accessToken(c: CrmCredentials, f: typeof fetch, resolve?: Opts["resolve"]): Promise<string> {
  if (c.refreshToken && c.clientId && c.clientSecret && c.tokenUrl) {
    await assertPublicUrl(c.tokenUrl, resolve);
    const res = await f(c.tokenUrl, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: c.refreshToken, client_id: c.clientId, client_secret: c.clientSecret }) });
    const j = (await res.json().catch(() => ({}))) as { access_token?: string };
    if (!res.ok || !j.access_token) throw new CrmHttpError(res.status, `could not get a new access token (${res.status}); reconnect the CRM`);
    return j.access_token;
  }
  if (c.accessToken) return c.accessToken;
  throw new CrmHttpError(null, "no access token saved for this CRM");
}

export async function sendToCrm(job: NativeJob, o: Opts = {}): Promise<NativeResult> {
  const f = o.fetch ?? fetch;
  try {
    const base = (await assertPublicUrl(job.baseUrl, o.resolve)).origin;
    const token = await accessToken(job.credentials, f, o.resolve);
    const auth = job.provider === "zoho" ? `Zoho-oauthtoken ${token}` : `Bearer ${token}`;
    const call = async (method: string, path: string, body?: unknown): Promise<any> => {
      const res = await f(base + path, { method, redirect: "manual", signal: AbortSignal.timeout(10_000), body: body === undefined ? undefined : JSON.stringify(body),
        headers: { authorization: auth, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) } });
      if (res.status >= 300 && res.status < 400) throw new CrmHttpError(res.status, `the CRM redirected (${res.status}); check the address`);
      const text = await res.text();
      if (!res.ok) throw new CrmHttpError(res.status, `${job.provider} answered ${res.status}: ${text.slice(0, 120)}`);
      return text ? JSON.parse(text) : {};
    };
    const A = ADAPTERS[job.provider];
    if (job.event === "ping") { await A.ping(call); return { ok: true, status: 200, error: null }; }
    const { phone } = job.lead;
    if (!phone) return { ok: true, status: null, error: null }; // nothing to match on (e.g. a call without a lead): not an error, not retried
    const note = noteFor(job.event, job.payload);
    if (!note && job.event !== "lead.created") return { ok: true, status: null, error: null };
    const id = (await A.find(call, phone)) ?? (await A.create(call, job.lead));
    if (note) await A.note(call, id, note, data(job.payload));
    return { ok: true, status: 200, error: null };
  } catch (e) {
    if (e instanceof CrmHttpError) return { ok: false, status: e.status, error: e.message.slice(0, 250) };
    return { ok: false, status: null, error: (e instanceof Error ? e.message : "failed").slice(0, 250) };
  }
}

type Call = (method: string, path: string, body?: unknown) => Promise<any>;
interface Adapter {
  ping(c: Call): Promise<void>;
  find(c: Call, phone: string): Promise<string | null>;
  create(c: Call, lead: NativeJob["lead"]): Promise<string>;
  note(c: Call, id: string, n: { title: string; body: string }, d: Record<string, unknown>): Promise<void>;
}
const lastName = (l: NativeJob["lead"]) => l.name?.trim() || l.phone || "Unknown caller";

const ADAPTERS: Record<CrmProvider, Adapter> = {
  hubspot: {
    ping: async (c) => { await c("GET", "/crm/v3/objects/contacts?limit=1"); },
    find: async (c, phone) => {
      const r = await c("POST", "/crm/v3/objects/contacts/search", { filterGroups: [{ filters: [{ propertyName: "phone", operator: "EQ", value: phone }] }], limit: 1 });
      return r.results?.[0]?.id ?? null;
    },
    create: async (c, l) => {
      const [first, ...rest] = lastName(l).split(" ");
      return (await c("POST", "/crm/v3/objects/contacts", { properties: { firstname: first, lastname: rest.join(" "), phone: l.phone, ...(l.email ? { email: l.email } : {}) } })).id;
    },
    note: async (c, id, n) => { await c("POST", "/crm/v3/objects/notes", { properties: { hs_timestamp: new Date().toISOString(), hs_note_body: `${n.title}\n${n.body}` }, associations: [{ to: { id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] }] }); },
  },
  salesforce: {
    ping: async (c) => { await c("GET", "/services/data/v60.0/"); },
    find: async (c, phone) => {
      for (const obj of ["Contact", "Lead"]) {
        const r = await c("GET", `/services/data/v60.0/query?q=${encodeURIComponent(`SELECT Id FROM ${obj} WHERE Phone = '${soql(phone)}' OR MobilePhone = '${soql(phone)}' LIMIT 1`)}`);
        if (r.records?.[0]?.Id) return String(r.records[0].Id);
      }
      return null;
    },
    create: async (c, l) => (await c("POST", "/services/data/v60.0/sobjects/Lead", { LastName: lastName(l), Company: "Voice AI caller", Phone: l.phone, ...(l.email ? { Email: l.email } : {}), LeadSource: "Voice AI" })).id,
    note: async (c, id, n) => { await c("POST", "/services/data/v60.0/sobjects/Task", { WhoId: id, Subject: n.title.slice(0, 255), Description: n.body.slice(0, 30000), Status: "Completed", TaskSubtype: "Call" }); },
  },
  zoho: {
    ping: async (c) => { await c("GET", "/crm/v6/settings/modules"); },
    find: async (c, phone) => {
      const r = await c("GET", `/crm/v6/Contacts/search?phone=${encodeURIComponent(phone)}`).catch((e: CrmHttpError) => { if (e.status === 204) return {}; throw e; });
      return r.data?.[0]?.id ?? null;
    },
    create: async (c, l) => (await c("POST", "/crm/v6/Contacts", { data: [{ Last_Name: lastName(l), Phone: l.phone, ...(l.email ? { Email: l.email } : {}), Lead_Source: "Voice AI" }] })).data?.[0]?.details?.id,
    note: async (c, id, n) => { await c("POST", "/crm/v6/Notes", { data: [{ Note_Title: n.title.slice(0, 120), Note_Content: n.body, Parent_Id: { module: { api_name: "Contacts" }, id } }] }); },
  },
  dynamics: {
    ping: async (c) => { await c("GET", "/api/data/v9.2/WhoAmI"); },
    find: async (c, phone) => {
      const r = await c("GET", `/api/data/v9.2/contacts?$select=contactid&$top=1&$filter=${encodeURIComponent(`telephone1 eq '${odata(phone)}' or mobilephone eq '${odata(phone)}'`)}`);
      return r.value?.[0]?.contactid ?? null;
    },
    create: async (c, l) => {
      const [first, ...rest] = lastName(l).split(" ");
      const r = await c("POST", "/api/data/v9.2/contacts?$select=contactid", { firstname: first, lastname: rest.join(" ") || first, telephone1: l.phone, ...(l.email ? { emailaddress1: l.email } : {}) });
      return r.contactid;
    },
    note: async (c, id, n, d) => { await c("POST", "/api/data/v9.2/phonecalls", { subject: n.title.slice(0, 200), description: n.body, "regardingobjectid_contact_phonecall@odata.bind": `/contacts(${id})`, directioncode: str(d.direction) !== "inbound", statecode: 1 }); },
  },
};
