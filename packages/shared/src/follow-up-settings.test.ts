import { describe, expect, it } from "vitest";
import { orgSettingsSchema } from "./domain";

describe("follow-up settings", () => {
  it("accepts e-mail as the follow-up channel next to WhatsApp and SMS", () => {
    for (const c of ["whatsapp", "sms", "email"] as const) expect(orgSettingsSchema.parse({ sms: { followUpChannel: c } }).sms.followUpChannel).toBe(c);
    expect(() => orgSettingsSchema.parse({ sms: { followUpChannel: "fax" } })).toThrow();
  });
  it("keeps the payment link empty by default and only takes full https links", () => {
    expect(orgSettingsSchema.parse({}).sms.paymentLink).toBe("");
    expect(orgSettingsSchema.parse({ sms: { paymentLink: " https://pages.razorpay.com/shop " } }).sms.paymentLink).toBe("https://pages.razorpay.com/shop");
    for (const bad of ["http://pay.example", "javascript:alert(1)", "pay.example/x", "https://a b"]) expect(() => orgSettingsSchema.parse({ sms: { paymentLink: bad } })).toThrow();
  });
});
