import { markPaymentPaid, reversePayment } from "@voiceai/db";
import { verifyPaystackSignature } from "@voiceai/providers";
import { paystackSecretKey } from "@/lib/payments";
import { getDb } from "@/lib/server";

/** Paystack says a charge succeeded (credit it) or a refund was processed (take the credit back). Signature checked on the exact body; amount and currency must match what we asked for. */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyPaystackSignature(raw, req.headers.get("x-paystack-signature"), paystackSecretKey())) return Response.json({ error: "bad_signature" }, { status: 400 });
  let e: any;
  try { e = JSON.parse(raw); } catch { return Response.json({ error: "bad_json" }, { status: 400 }); }
  if (e?.event === "refund.processed") {
    const r = e.data, amount = Number(r?.amount), key = String(r?.refund_reference ?? r?.id ?? "");
    if (typeof r?.transaction_reference !== "string" || !Number.isFinite(amount) || !key) return Response.json({ error: "unexpected_shape" }, { status: 400 });
    const outcome = await reversePayment(getDb(), "paystack", r.transaction_reference, amount, "add", key);
    if (outcome === "unknown") console.error(`paystack refund for a payment we do not know (${r.transaction_reference})`);
    return Response.json({ ok: true, outcome });
  }
  if (e?.event !== "charge.success" || e.data?.status !== "success") return Response.json({ ok: true, ignored: e?.event ?? null });
  const d = e.data;
  if (typeof d.reference !== "string" || typeof d.amount !== "number") return Response.json({ error: "unexpected_shape" }, { status: 400 });
  const outcome = await markPaymentPaid(getDb(), "paystack", d.reference, String(d.id ?? ""), d.amount, String(d.currency ?? ""));
  if (outcome !== "credited" && outcome !== "already") console.error(`paystack webhook ${outcome} for ${d.reference}`);
  return Response.json({ ok: true, outcome });
}
