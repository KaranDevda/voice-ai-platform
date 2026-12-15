import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createPayments, verifyCashfreeSignature, verifyCryptomusSignature, verifyFlutterwaveHash, verifyPaystackSignature, verifyRazorpaySignature, verifyStripeSignature } from "./payments";

const hmac = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("hex");

describe("webhook signatures", () => {
  it("Razorpay: accepts the exact body, refuses a changed one or a wrong secret", () => {
    const body = '{"event":"payment_link.paid"}';
    expect(verifyRazorpaySignature(body, hmac("s", body), "s")).toBe(true);
    expect(verifyRazorpaySignature(body + " ", hmac("s", body), "s")).toBe(false);
    expect(verifyRazorpaySignature(body, hmac("s", body), "other")).toBe(false);
    expect(verifyRazorpaySignature(body, undefined, "s")).toBe(false);
  });
  it("Stripe: checks t and v1, and refuses old timestamps", () => {
    const body = '{"type":"checkout.session.completed"}', t = 1_700_000_000;
    const header = `t=${t},v1=${hmac("whsec", `${t}.${body}`)}`;
    expect(verifyStripeSignature(body, header, "whsec", t + 10)).toBe(true);
    expect(verifyStripeSignature(body, header, "whsec", t + 3600)).toBe(false);
    expect(verifyStripeSignature(body, `t=${t},v1=deadbeef`, "whsec", t)).toBe(false);
    expect(verifyStripeSignature(body, null, "whsec", t)).toBe(false);
  });
});

describe("gateway calls", () => {
  it("Razorpay payment link carries the amount in paise and our payment id", async () => {
    let sent: any, auth = "";
    const p = createPayments({ razorpay: { keyId: "k", keySecret: "s" }, fetch: (async (_u: string, init: any) => { sent = JSON.parse(init.body); auth = init.headers.authorization; return new Response(JSON.stringify({ id: "plink_1", short_url: "https://rzp.io/x" })); }) as any });
    expect(await p.razorpayLink({ amountPaise: 50000, paymentId: "pay-uuid", description: "Credit", callbackUrl: "https://app/billing" })).toEqual({ id: "plink_1", url: "https://rzp.io/x" });
    expect(sent).toMatchObject({ amount: 50000, currency: "INR", reference_id: "pay-uuid", notes: { payment_id: "pay-uuid" } });
    expect(auth).toBe(`Basic ${Buffer.from("k:s").toString("base64")}`);
  });
  it("Stripe checkout is made in rupees with our payment id", async () => {
    let form = "";
    const p = createPayments({ stripeSecretKey: "sk", fetch: (async (_u: string, init: any) => { form = String(init.body); return new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/x" })); }) as any });
    expect(await p.stripeCheckout({ amountMinor: 50000, currency: "INR", paymentId: "pay-uuid", description: "Credit", successUrl: "https://a/s", cancelUrl: "https://a/c" })).toEqual({ id: "cs_1", url: "https://checkout.stripe.com/x" });
    expect(form).toContain("line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=inr");
    expect(form).toContain("unit_amount%5D=50000");
    expect(form).toContain("client_reference_id=pay-uuid");
    await p.stripeCheckout({ amountMinor: 1000, currency: "USD", paymentId: "p2", description: "Credit", successUrl: "https://a/s", cancelUrl: "https://a/c" });
    expect(form).toContain("%5Bcurrency%5D=usd"); expect(form).toContain("%5Bunit_amount%5D=1000");
  });
  it("says so plainly when a gateway is not set up", async () => {
    await expect(createPayments({}).razorpayLink({ amountPaise: 10000, paymentId: "x", description: "c", callbackUrl: "https://a" })).rejects.toThrow(/not set up/);
  });
});

describe("more gateways", () => {
  it("Paystack: HMAC-SHA512 of the body", () => {
    const body = '{"event":"charge.success"}', sig = createHmac("sha512", "sk").update(body).digest("hex");
    expect(verifyPaystackSignature(body, sig, "sk")).toBe(true);
    expect(verifyPaystackSignature(body + "x", sig, "sk")).toBe(false);
    expect(verifyPaystackSignature(body, null, "sk")).toBe(false);
  });
  it("Flutterwave: the secret hash must match exactly", () => {
    expect(verifyFlutterwaveHash("abc", "abc")).toBe(true);
    expect(verifyFlutterwaveHash("abd", "abc")).toBe(false);
    expect(verifyFlutterwaveHash(undefined, "abc")).toBe(false);
  });
  it("Cryptomus: md5(base64(body without sign, slashes escaped) + key)", () => {
    const rest = { type: "payment", uuid: "u-1", order_id: "o-1", amount: "10.00", currency: "USD", status: "paid", url: "https://pay.cryptomus.com/pay/u-1" };
    const json = JSON.stringify(rest).replace(/\//g, "\\/");
    const sign = createHash("md5").update(Buffer.from(json).toString("base64") + "key").digest("hex");
    expect(verifyCryptomusSignature({ ...rest, sign }, "key")).toBe(true);
    expect(verifyCryptomusSignature({ ...rest, status: "cancel", sign }, "key")).toBe(false);
    expect(verifyCryptomusSignature(rest, "key")).toBe(false);
  });
  it("PayPal: gets a token, makes an order in dollars and captures it", async () => {
    const calls: string[] = [];
    const p = createPayments({ paypal: { clientId: "c", clientSecret: "s", baseUrl: "https://paypal.test" }, fetch: (async (u: string, init: any) => {
      calls.push(`${init.method} ${new URL(u).pathname}`);
      if (u.endsWith("/oauth2/token")) return new Response(JSON.stringify({ access_token: "tok" }));
      if (u.endsWith("/checkout/orders")) { expect(JSON.parse(init.body).purchase_units[0].amount).toEqual({ currency_code: "USD", value: "10.00" }); return new Response(JSON.stringify({ id: "ORD1", links: [{ rel: "payer-action", href: "https://paypal.test/approve" }] })); }
      return new Response(JSON.stringify({ status: "COMPLETED", purchase_units: [{ payments: { captures: [{ id: "CAP1", status: "COMPLETED", amount: { value: "10.00", currency_code: "USD" } }] } }] }));
    }) as any });
    expect(await p.paypalOrder({ amountMinor: 1000, currency: "USD", paymentId: "pid", description: "Credit", returnUrl: "https://a/r", cancelUrl: "https://a/c" })).toEqual({ id: "ORD1", url: "https://paypal.test/approve" });
    expect(await p.paypalCapture("ORD1")).toEqual({ completed: true, captureId: "CAP1", amountMinor: 1000, currency: "USD" });
    expect(calls).toContain("POST /v2/checkout/orders/ORD1/capture");
  });
  it("Flutterwave: verifies a transaction with the secret key and reports what Flutterwave says", async () => {
    let url = "", auth = "";
    const reply = (body: unknown) => createPayments({ flutterwaveSecretKey: "FLWSECK_TEST-x", fetch: (async (u: string, init: any) => { url = u; auth = init.headers.authorization; return new Response(JSON.stringify(body)); }) as any });
    expect(await reply({ status: "success", data: { id: 99, tx_ref: "pid-1", status: "successful", amount: 10.5, currency: "NGN" } }).flutterwaveVerify("99")).toEqual({ successful: true, txRef: "pid-1", amountMinor: 1050, currency: "NGN", id: "99" });
    expect(url).toBe("https://api.flutterwave.com/v3/transactions/99/verify"); expect(auth).toBe("Bearer FLWSECK_TEST-x");
    expect((await reply({ status: "success", data: { id: 99, tx_ref: "pid-1", status: "failed", amount: 10, currency: "NGN" } }).flutterwaveVerify("99")).successful).toBe(false);
  });
});

describe("Cashfree", () => {
  const sign = (secret: string, ts: string, body: string) => createHmac("sha256", secret).update(`${ts}${body}`).digest("base64");
  const now = 1_800_000_000;
  it("accepts the exact body and timestamp, refuses a changed body, a wrong secret or an old timestamp", () => {
    const body = '{"type":"PAYMENT_SUCCESS_WEBHOOK"}', ts = String(now * 1000);
    expect(verifyCashfreeSignature(body, sign("s", ts, body), ts, "s", now)).toBe(true);
    expect(verifyCashfreeSignature(body + " ", sign("s", ts, body), ts, "s", now)).toBe(false);
    expect(verifyCashfreeSignature(body, sign("s", ts, body), ts, "other", now)).toBe(false);
    const old = String((now - 3600) * 1000);
    expect(verifyCashfreeSignature(body, sign("s", old, body), old, "s", now)).toBe(false);
    expect(verifyCashfreeSignature(body, null, ts, "s", now)).toBe(false);
  });
  it("creates an order in rupees with our payment id as the order id (sandbox by default)", async () => {
    let url = "", init: RequestInit = {};
    const g = createPayments({ cashfree: { appId: "APP", secretKey: "SEC" }, fetch: (async (u: string, i: RequestInit) => { url = u; init = i; return new Response(JSON.stringify({ order_id: "pid-1", payment_session_id: "session_abc" })); }) as unknown as typeof fetch });
    const o = await g.cashfreeOrder({ amountMinor: 50000, paymentId: "pid-1", description: "Voice AI credit", email: "a@b.co", customerId: "user-1", returnUrl: "https://x/billing?paid=1" });
    expect(o).toEqual({ id: "pid-1", sessionId: "session_abc", env: "sandbox" });
    expect(url).toBe("https://sandbox.cashfree.com/pg/orders");
    const sent = JSON.parse(String(init.body)), h = init.headers as Record<string, string>;
    expect(sent).toMatchObject({ order_id: "pid-1", order_amount: 500, order_currency: "INR" });
    expect(h["x-client-id"]).toBe("APP"); expect(h["x-client-secret"]).toBe("SEC"); expect(h["x-api-version"]).toBeTruthy();
  });
  it("keeps the session id exactly as Cashfree returns it, even with a doubled 'payment'", async () => {
    const g = createPayments({ cashfree: { appId: "A", secretKey: "S" }, fetch: (async () => new Response(JSON.stringify({ order_id: "o1", payment_session_id: "session_abcpaymentpayment" }))) as unknown as typeof fetch });
    expect((await g.cashfreeOrder({ amountMinor: 100, paymentId: "o1", description: "d", email: "e@e.co", customerId: "u", returnUrl: "https://x" })).sessionId).toBe("session_abcpaymentpayment");
  });
  it("uses the production address when asked, and says plainly when it is not set up", async () => {
    let url = "";
    const live = createPayments({ cashfree: { appId: "A", secretKey: "S", env: "production" }, fetch: (async (u: string) => { url = u; return new Response(JSON.stringify({ order_status: "PAID", order_amount: 12.5, order_currency: "INR" })); }) as unknown as typeof fetch });
    expect(await live.cashfreeOrderStatus("pid-9")).toEqual({ paid: true, amountMinor: 1250, currency: "INR" });
    expect(url).toBe("https://api.cashfree.com/pg/orders/pid-9");
    await expect(createPayments({}).cashfreeOrder({ amountMinor: 100, paymentId: "p", description: "d", email: "e@e.co", customerId: "u", returnUrl: "https://x" })).rejects.toThrow(/Cashfree is not set up/);
  });
});

import { cryptomusRefund, flutterwaveRefund } from "./payments";
describe("refund notices", () => {
  it("Flutterwave: reads a completed refund, in minor units, with every reference to try", () => {
    const n = flutterwaveRefund({ event: "refund.completed", data: { id: 77, status: "completed", tx_ref: "T1", tx_id: 999, amount_refunded: 12.5 } });
    expect(n).toEqual({ refs: ["T1", "999"], amountMinor: 1250, key: "refund-77" });
  });
  it("Flutterwave: ignores charges, failed refunds and notices without an amount", () => {
    expect(flutterwaveRefund({ event: "charge.completed", data: { status: "successful" } })).toBeNull();
    expect(flutterwaveRefund({ event: "refund.completed", data: { id: 1, status: "failed", tx_ref: "T", amount: 5 } })).toBeNull();
    expect(flutterwaveRefund({ event: "refund.completed", data: { id: 1, tx_ref: "T" } })).toBeNull();
    expect(flutterwaveRefund(null)).toBeNull();
  });
  it("Cryptomus: only refund_paid counts, by invoice uuid", () => {
    expect(cryptomusRefund({ status: "refund_paid", uuid: "u1", amount: "10.00", currency: "USD" })).toEqual({ refs: ["u1"], amountMinor: 1000, key: "refund-u1" });
    expect(cryptomusRefund({ status: "refund_process", uuid: "u1", amount: "10" })).toBeNull();
    expect(cryptomusRefund({ status: "paid", uuid: "u1", amount: "10" })).toBeNull();
    expect(cryptomusRefund({ status: "refund_paid", uuid: "u1", amount: "0" })).toBeNull();
  });
});
