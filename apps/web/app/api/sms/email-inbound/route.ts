import { timingSafeEqual } from "node:crypto";
import { recordInboundEmail } from "@voiceai/db";
import { getDb } from "@/lib/server";

/**
 * A reply to a follow-up e-mail. Point your mail service's "inbound" / "parse" webhook at
 *   POST /api/sms/email-inbound?secret=<EMAIL_INBOUND_SECRET>      (or send the secret in the x-inbound-secret header)
 * It takes JSON { from, subject, text, inReplyTo } or the form posts of Mailgun (sender, Subject, body-plain, In-Reply-To),
 * SendGrid (from, subject, text, headers) and Postmark (From, Subject, TextBody, Headers). The reply is filed on the lead's e-mail history.
 */
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const pick = (o: Record<string, unknown>, ...keys: string[]) => { for (const k of keys) { const v = o[k]; if (typeof v === "string" && v.trim()) return v; } return ""; };
const headerOf = (raw: unknown, name: string) => {
  if (Array.isArray(raw)) { const h = raw.find((x) => x && typeof x === "object" && String((x as { Name?: unknown }).Name).toLowerCase() === name.toLowerCase()) as { Value?: unknown } | undefined; return typeof h?.Value === "string" ? h.Value : ""; }
  if (typeof raw === "string") { const m = new RegExp(`^${name}:\\s*(.+)$`, "im").exec(raw); return m ? m[1]!.trim() : ""; }
  return "";
};

export async function POST(req: Request) {
  const secret = process.env.EMAIL_INBOUND_SECRET?.trim();
  if (!secret) return Response.json({ error: "not_set_up", message: "EMAIL_INBOUND_SECRET is not set on the server" }, { status: 503 });
  const sent = req.headers.get("x-inbound-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";
  if (!sent || !same(sent, secret)) return Response.json({ error: "bad_secret" }, { status: 401 });
  const type = req.headers.get("content-type") ?? "";
  let o: Record<string, unknown> = {};
  try {
    if (type.includes("application/json")) o = (await req.json()) ?? {};
    else if (type.includes("form")) o = Object.fromEntries([...(await req.formData()).entries()].filter(([, v]) => typeof v === "string"));
    else return Response.json({ error: "unsupported_type" }, { status: 415 });
  } catch { return Response.json({ error: "bad_body" }, { status: 400 }); }
  const headers = o.Headers ?? o.headers ?? o["message-headers"];
  const from = pick(o, "from", "From", "sender"), text = pick(o, "text", "TextBody", "body-plain", "stripped-text", "body").slice(0, 20_000);
  const inReplyTo = pick(o, "inReplyTo", "in_reply_to", "In-Reply-To") || headerOf(headers, "In-Reply-To");
  if (!from || !text) return Response.json({ error: "unexpected_shape", message: "needs a sender and a text" }, { status: 400 });
  try {
    const lead = await recordInboundEmail(getDb(), { inReplyTo, from, subject: pick(o, "subject", "Subject").slice(0, 300), text });
    if (!lead) console.info("e-mail reply matched no lead and was not stored");
    return Response.json({ ok: true, stored: !!lead });
  } catch (e) { console.error("e-mail reply could not be saved:", e instanceof Error ? e.message : e); return Response.json({ error: "failed" }, { status: 500 }); }
}
