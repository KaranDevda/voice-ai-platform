import { describe, expect, it } from "vitest";
import { sendEmail, smtpFromEnv, smtpSummary } from "./email";

describe("SMTP settings", () => {
  it("is off until the host and the sender are set", () => {
    expect(smtpFromEnv({})).toBeNull();
    expect(smtpFromEnv({ SMTP_HOST: "mail.example.com" })).toBeNull();
  });
  it("reads the settings, defaulting to port 587 and using TLS on 465", () => {
    expect(smtpFromEnv({ SMTP_HOST: "m.example.com", SMTP_FROM: "a@example.com" })).toMatchObject({ port: 587, secure: false });
    expect(smtpFromEnv({ SMTP_HOST: "m.example.com", SMTP_FROM: "a@example.com", SMTP_PORT: "465" })).toMatchObject({ port: 465, secure: true });
  });
  it("never shows the password", () => {
    const s = smtpSummary(smtpFromEnv({ SMTP_HOST: "m.example.com", SMTP_FROM: "a@example.com", SMTP_USER: "u", SMTP_PASS: "secret" }));
    expect(JSON.stringify(s)).not.toContain("secret");
    expect(smtpSummary(null)).toEqual({ configured: false });
  });
  it("refuses a bad address before connecting", async () => {
    const cfg = smtpFromEnv({ SMTP_HOST: "127.0.0.1", SMTP_FROM: "a@example.com" })!;
    await expect(sendEmail(cfg, { to: "not an address", subject: "x", text: "y" })).rejects.toThrow(/looks wrong/);
  });
});

import { renderEmailHtml } from "./email";
describe("renderEmailHtml", () => {
  it("puts the message in the layout, with paragraphs and clickable links", () => {
    const h = renderEmailHtml({ brand: "Bizfy Voice AI", text: "Hi Asha,\n\nPay here: https://pay.example.com/x?a=1&b=2." });
    expect(h).toContain("Bizfy Voice AI");
    expect(h).toContain('<a href="https://pay.example.com/x?a=1&amp;b=2"');
    expect(h.match(/<p /g)?.length).toBe(2);
    expect(h).toContain("reply STOP");
  });
  it("never lets a message inject HTML", () => {
    const h = renderEmailHtml({ brand: "<b>X</b>", text: "<script>alert(1)</script> \"hi\"" });
    expect(h).not.toContain("<script>");
    expect(h).toContain("&lt;script&gt;");
    expect(h).toContain("&lt;b&gt;X&lt;/b&gt;");
  });
});

describe("renderEmailHtml logo and contact lines", () => {
  it("shows the logo from an attachment and the contact lines", () => {
    const h = renderEmailHtml({ brand: "Bizfy", text: "Hi", logoCid: "bizfy-logo", website: "https://bizfy.example", support: "help@bizfy.example" });
    expect(h).toContain('src="cid:bizfy-logo"');
    expect(h).toContain('href="mailto:help@bizfy.example"');
    expect(h).toContain("bizfy.example</a>");
  });
  it("refuses a strange logo id, a non-web address and a bad support address", () => {
    const h = renderEmailHtml({ brand: "Bizfy", text: "Hi", logoCid: 'x" onerror="1', website: "javascript:alert(1)", support: "not an address" });
    expect(h).not.toContain("cid:");
    expect(h).not.toContain("javascript:");
    expect(h).not.toContain("mailto:");
  });
});
