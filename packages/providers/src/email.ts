import nodemailer from "nodemailer";
import { ProviderError } from "./types";

/** Outgoing e-mail through the platform's own SMTP server. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM (SMTP_SECURE=true for port 465). */
export interface SmtpConfig { host: string; port: number; user?: string; pass?: string; from: string; secure: boolean }

/** The settings from the environment, or null when e-mail is not set up. */
export function smtpFromEnv(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim(), from = env.SMTP_FROM?.trim();
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT) || 587;
  return { host, port, user: env.SMTP_USER || undefined, pass: env.SMTP_PASS || undefined, from, secure: env.SMTP_SECURE === "true" || port === 465 };
}

/** What may be shown to staff: never the password. */
export const smtpSummary = (c: SmtpConfig | null) => (c ? { configured: true as const, host: c.host, port: c.port, user: c.user ?? null, from: c.from, secure: c.secure } : { configured: false as const });

const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export async function sendEmail(cfg: SmtpConfig, m: { to: string; subject: string; text: string; html?: string; replyTo?: string; attachments?: { filename: string; content: Buffer; cid: string; contentType?: string }[] }): Promise<{ messageId: string }> {
  if (!ADDRESS.test(m.to)) throw new ProviderError("the e-mail address looks wrong", 400, "smtp");
  const transport = nodemailer.createTransport({
    host: cfg.host, port: cfg.port, secure: cfg.secure, auth: cfg.user ? { user: cfg.user, pass: cfg.pass ?? "" } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  try {
    const r = await transport.sendMail({ from: cfg.from, to: m.to, subject: m.subject.replace(/[\r\n]+/g, " ").slice(0, 200), text: m.text, html: m.html, ...(m.attachments?.length ? { attachments: m.attachments } : {}), ...(m.replyTo && ADDRESS.test(m.replyTo) ? { replyTo: m.replyTo } : {}) });
    return { messageId: String(r.messageId ?? "") };
  } catch (e) {
    throw new ProviderError(`the mail server refused it: ${e instanceof Error ? e.message.slice(0, 200) : "unknown error"}`, 502, "smtp");
  } finally { transport.close(); }
}

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Escaped text with web links made clickable (only http and https). */
const linkify = (t: string) => esc(t).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g, '<a href="$1" style="color:#3B5BFF;text-decoration:underline">$1</a>');

/**
 * The branded e-mail layout: a coloured header with the name, the message in a white card (blank line = new paragraph, links clickable),
 * and a small footer. Everything is escaped, so a name or a message can never inject HTML. Pair it with the plain `text` for mail apps that do not show HTML.
 */
export function renderEmailHtml(o: { brand: string; text: string; footer?: string; accent?: string; logoCid?: string; website?: string; support?: string }): string {
  const accent = /^#[0-9a-fA-F]{6}$/.test(o.accent ?? "") ? o.accent! : "#3B5BFF";
  const paras = o.text.replace(/\r\n/g, "\n").trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px 0;font-size:16px;line-height:1.6;color:#1B2146">${linkify(p).replace(/\n/g, "<br>")}</p>`).join("");
  const footer = o.footer ?? "You are getting this e-mail because you spoke with us. Reply to this e-mail to reach us, or reply STOP to stop receiving e-mails.";
  return `<!doctype html><html><body style="margin:0;padding:0;background:#EEF1FA"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF1FA;padding:24px 12px"><tr><td align="center">`
    + `<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;font-family:Helvetica,Arial,sans-serif">`
    + `<tr><td style="background:#141936;padding:22px 28px">${o.logoCid && /^[A-Za-z0-9_.@-]{1,80}$/.test(o.logoCid) ? `<img src="cid:${o.logoCid}" alt="${esc(o.brand)}" height="34" style="display:block;height:34px;width:auto;border:0">` : `<span style="font-size:20px;font-weight:700;color:#ffffff;letter-spacing:.5px">${esc(o.brand)}</span>`}</td></tr>`
    + `<tr><td style="height:4px;background:${accent};line-height:4px;font-size:0">&nbsp;</td></tr>`
    + `<tr><td style="padding:30px 28px 14px 28px">${paras}</td></tr>`
    + `<tr><td style="padding:18px 28px 26px 28px;border-top:1px solid #E3E7F5;font-size:12px;line-height:1.5;color:#7A82A8">${esc(footer)}<br><br><strong style="color:#1B2146">${esc(o.brand)}</strong>${o.website && /^https?:\/\//.test(o.website) ? `<br><a href="${esc(o.website)}" style="color:#3B5BFF;text-decoration:none">${esc(o.website.replace(/^https?:\/\//, ""))}</a>` : ""}${o.support && ADDRESS.test(o.support) ? `<br><a href="mailto:${esc(o.support)}" style="color:#3B5BFF;text-decoration:none">${esc(o.support)}</a>` : ""}</td></tr>`
    + `</table></td></tr></table></body></html>`;
}
