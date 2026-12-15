import { markPaymentPaid, reversePayment } from "@voiceai/db";
import { cryptomusRefund, verifyCryptomusSignature } from "@voiceai/providers";
import { cryptomusApiKey } from "@/lib/payments";
import { getDb } from "@/lib/server";

/** Cryptomus says an invoice was paid (credit it) or refunded ("refund_paid": take the credit back). The signature in the body is checked; only "paid" counts, for the invoice amount and currency. */
export async function POST(req: Request) {
  const e = await req.json().catch(() => null) as Record<string, any> | null;
  if (!e || !verifyCryptomusSignature(e, cryptomusApiKey())) return Response.json({ error: "bad_signature" }, { status: 400 });
  const refund = cryptomusRefund(e);
  if (refund) {
    const outcome = await reversePayment(getDb(), "cryptomus", refund.refs[0]!, refund.amountMinor, "add", refund.key);
    if (outcome === "unknown") console.error(`cryptomus refund for a payment we do not know (${refund.refs[0]})`);
    return Response.json({ ok: true, outcome });
  }
  if (e.status !== "paid" && e.status !== "paid_over") return Response.json({ ok: true, ignored: e.status ?? null });
  if (typeof e.uuid !== "string" || !e.amount) return Response.json({ error: "unexpected_shape" }, { status: 400 });
  const outcome = await markPaymentPaid(getDb(), "cryptomus", e.uuid, String(e.txid ?? ""), Math.round(Number(e.amount) * 100), String(e.currency ?? ""));
  if (outcome !== "credited" && outcome !== "already") console.error(`cryptomus webhook ${outcome} for ${e.uuid}`);
  return Response.json({ ok: true, outcome });
}
