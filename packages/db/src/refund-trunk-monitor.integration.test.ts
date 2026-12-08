import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "./client";
import { reversePayment } from "./billing";
import { getUserLanguage, isLanguageCode, setUserLanguage } from "./login";
import { saveTrunkHealthScheduled, trunkAlertDone, trunksDue } from "./sip-trunks";
import { creditLedger, organizations, payments, sipTrunks, users } from "./schema";
import { eq, sql } from "drizzle-orm";

const ownerUrl = process.env.TEST_DATABASE_URL;
const appUrl = process.env.TEST_APP_DATABASE_URL;

describe.skipIf(!ownerUrl || !appUrl)("refunds from other gateways and scheduled SIP trunk monitoring", () => {
  const owner = createDb(ownerUrl ?? ""), app = createDb(appUrl ?? "");
  const tag = randomUUID().slice(0, 8);
  let orgId = "", trunkId = "";
  const balance = async () => Number((await owner.db.select({ b: sql<string>`coalesce(sum(${creditLedger.deltaPaise}),0)` }).from(creditLedger).where(eq(creditLedger.orgId, orgId)))[0]!.b);
  const checks = [{ name: "calls", status: "down", detail: "all failed" }];

  beforeAll(async () => {
    const [o] = await owner.db.insert(organizations).values({ name: `Ref-${tag}` }).returning(); orgId = o!.id;
    const [p] = await owner.db.insert(payments).values({ orgId, gateway: "paystack", amountPaise: 100_000, currency: "INR", status: "paid", gatewayRef: `ps_ref_${tag}`, gatewayPaymentId: `4001${tag}` }).returning();
    await owner.db.insert(creditLedger).values({ orgId, deltaPaise: 100_000, reason: "topup", ref: p!.id, idempotencyKey: `payment:${p!.id}` });
    const [t] = await owner.db.insert(sipTrunks).values({ orgId, name: `T-${tag}`, providerTrunkSid: `TK${tag}` }).returning(); trunkId = t!.id;
  });
  afterAll(async () => { await owner.pool.end(); await app.pool.end(); });

  it("a Paystack refund is found by the original reference and taken back once", async () => {
    expect(await reversePayment(app.db, "paystack", `ps_ref_${tag}`, 25_000, "add", "rf_1")).toBe("reversed");
    expect(await balance()).toBe(75_000);
    expect(await reversePayment(app.db, "paystack", `ps_ref_${tag}`, 25_000, "add", "rf_1")).toBe("already");
    expect(await reversePayment(app.db, "paystack", "nope", 100, "add", "rf_2")).toBe("unknown");
    expect(await balance()).toBe(75_000);
  });

  it("a trunk is due until checked, and admins are told once per problem and once on recovery", async () => {
    expect((await trunksDue(app.db, 5, 100)).some((t) => t.id === trunkId)).toBe(true);
    const now = () => new Date().toISOString();
    expect((await saveTrunkHealthScheduled(app.db, trunkId, { status: "down", checks, checkedAt: now() })).notify).toBe("bad");
    expect((await trunksDue(app.db, 5, 100)).some((t) => t.id === trunkId)).toBe(false);
    // Before the alert e-mail is confirmed it is still pending, so a failed e-mail is retried.
    expect((await saveTrunkHealthScheduled(app.db, trunkId, { status: "down", checks, checkedAt: now() })).notify).toBe("bad");
    await trunkAlertDone(app.db, trunkId, "down");
    expect((await saveTrunkHealthScheduled(app.db, trunkId, { status: "down", checks, checkedAt: now() })).notify).toBe("");
    expect((await saveTrunkHealthScheduled(app.db, trunkId, { status: "degraded", checks, checkedAt: now() })).notify).toBe("bad");
    await trunkAlertDone(app.db, trunkId, "degraded");
    expect((await saveTrunkHealthScheduled(app.db, trunkId, { status: "ok", checks: [], checkedAt: now() })).notify).toBe("recovered");
    await trunkAlertDone(app.db, trunkId, "ok");
    expect((await saveTrunkHealthScheduled(app.db, trunkId, { status: "ok", checks: [], checkedAt: now() })).notify).toBe("");
  });

  it("a SIP address monitor (no carrier account) is due for the worker even when Twilio is off, and a Twilio trunk is not", async () => {
    const [m] = await owner.db.insert(sipTrunks).values({ orgId, carrier: "generic", name: `M-${tag}`, providerTrunkSid: `monitor:${tag}`, originationUrls: ["sip:pbx.example.com"] }).returning();
    const noTwilio = await trunksDue(app.db, 5, 100, false);
    expect(noTwilio.find((t) => t.id === m!.id)).toMatchObject({ carrier: "generic", originationUrls: ["sip:pbx.example.com"] });
    expect(noTwilio.some((t) => t.id === trunkId)).toBe(false);
    expect((await trunksDue(app.db, 5, 100, true)).some((t) => t.id === m!.id)).toBe(true);
  });

  it("a person's chosen language is saved on the account and read back; bad codes are refused", async () => {
    const [u] = await owner.db.insert(users).values({ orgId, email: `lang-${tag}@example.test`, passwordHash: "x" }).returning();
    expect(await getUserLanguage(app.db, orgId, u!.id)).toBeNull();
    await setUserLanguage(app.db, orgId, u!.id, "hi");
    expect(await getUserLanguage(app.db, orgId, u!.id)).toBe("hi");
    await expect(setUserLanguage(app.db, orgId, u!.id, "x; drop table users")).rejects.toThrow();
    expect(isLanguageCode("pt-BR")).toBe(true);
    expect(isLanguageCode("")).toBe(false);
  });
});
