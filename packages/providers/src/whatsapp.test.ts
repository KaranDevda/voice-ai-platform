import { describe, expect, it } from "vitest";
import { createWhatsApp } from "./whatsapp";

const ok = (calls: any[]) => (async (url: string, init: RequestInit) => { calls.push({ url, body: JSON.parse(String(init.body)), auth: (init.headers as any).authorization }); return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 }); }) as unknown as typeof fetch;

describe("whatsapp", () => {
  it("sends free text with digits-only number", async () => {
    const calls: any[] = [];
    const r = await createWhatsApp({ accessToken: "t", phoneNumberId: "123", fetch: ok(calls) }).send({ to: "+91 98123-45678", text: "Hi" });
    expect(r.messageId).toBe("wamid.1");
    expect(calls[0].url).toContain("/v21.0/123/messages");
    expect(calls[0].body).toMatchObject({ to: "919812345678", type: "text", text: { body: "Hi" } });
    expect(calls[0].auth).toBe("Bearer t");
  });
  it("sends a template with the text as its variable, newlines flattened", async () => {
    const calls: any[] = [];
    await createWhatsApp({ accessToken: "t", phoneNumberId: "1", language: "hi", fetch: ok(calls) }).send({ to: "+919812345678", text: "a\n\nb", template: "follow_up" });
    expect(calls[0].body.template).toMatchObject({ name: "follow_up", language: { code: "hi" }, components: [{ parameters: [{ text: "a b" }] }] });
  });
  it("explains the 24-hour rule and other errors", async () => {
    const f = (async () => new Response(JSON.stringify({ error: { code: 131047, message: "Re-engagement message" } }), { status: 400 })) as unknown as typeof fetch;
    await expect(createWhatsApp({ accessToken: "t", phoneNumberId: "1", fetch: f }).send({ to: "+919812345678", text: "x" })).rejects.toThrow(/24-hour/);
    await expect(createWhatsApp({ accessToken: "t", phoneNumberId: "1", fetch: f }).send({ to: "12", text: "x" })).rejects.toThrow(/valid phone/);
  });
});
