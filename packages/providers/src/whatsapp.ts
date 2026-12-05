/**
 * WhatsApp through Meta's Cloud API. Needs a WhatsApp Business phone number id and an access token (Meta for Developers > WhatsApp > API setup).
 * Starting a conversation needs a template that Meta has approved; with `template` set, the text is sent as the template's one variable ({{1}}).
 * Without a template the text goes as a free message, which Meta only delivers inside 24 hours after the person last wrote to you.
 */
export interface WhatsAppConfig { accessToken: string; phoneNumberId: string; apiVersion?: string; language?: string; fetch?: typeof fetch; baseUrl?: string }

export function createWhatsApp(c: WhatsAppConfig) {
  const f = c.fetch ?? fetch;
  const base = c.baseUrl ?? "https://graph.facebook.com";
  return {
    async send(i: { to: string; text: string; template?: string | null }): Promise<{ messageId: string }> {
      const to = i.to.replace(/\D/g, ""); // Meta wants digits only, no +
      if (to.length < 8) throw new Error("not a valid phone number");
      const body = i.template
        ? { messaging_product: "whatsapp", to, type: "template", template: { name: i.template, language: { code: c.language ?? "en" }, components: [{ type: "body", parameters: [{ type: "text", text: i.text.replace(/\s*\n+\s*/g, " ").slice(0, 1000) }] }] } }
        : { messaging_product: "whatsapp", to, type: "text", text: { body: i.text.slice(0, 4096), preview_url: false } };
      const res = await f(`${base}/${c.apiVersion ?? "v21.0"}/${encodeURIComponent(c.phoneNumberId)}/messages`, {
        method: "POST", signal: AbortSignal.timeout(15_000), body: JSON.stringify(body),
        headers: { authorization: `Bearer ${c.accessToken}`, "content-type": "application/json" },
      });
      const j = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }>; error?: { message?: string; code?: number; error_data?: { details?: string } } };
      if (!res.ok || !j.messages?.[0]?.id) {
        const e = j.error;
        const hint = e?.code === 131047 || e?.code === 131026 ? " (outside the 24-hour window: use an approved template)" : "";
        throw new Error(`WhatsApp answered ${res.status}: ${(e?.error_data?.details ?? e?.message ?? "no message id").slice(0, 160)}${hint}`);
      }
      return { messageId: j.messages[0].id };
    },
  };
}
export type WhatsApp = ReturnType<typeof createWhatsApp>;
