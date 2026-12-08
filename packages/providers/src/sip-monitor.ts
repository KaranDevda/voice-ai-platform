import { probeSipEndpoint, type TrunkHealth, type TrunkHealthStatus } from "./twilio";

/** One verdict from the reachability of each SIP address. Pure, so the rule is unit-tested. */
export function computeEndpointHealth(endpoints: Array<{ sipUrl: string; reachable: boolean }>): TrunkHealth {
  if (endpoints.length === 0) return { status: "degraded", checks: [{ name: "sip address", status: "degraded", detail: "No SIP address is set to test." }] };
  const down = endpoints.filter((e) => !e.reachable);
  const status: TrunkHealthStatus = down.length === 0 ? "ok" : down.length === endpoints.length ? "down" : "degraded";
  const detail = down.length === 0 ? `${endpoints.length === 1 ? "The SIP address answered" : `All ${endpoints.length} SIP addresses answered`}: ${endpoints.map((e) => e.sipUrl).join(", ")}.`
    : down.length === endpoints.length ? `No SIP address answered: ${down.map((e) => e.sipUrl).join(", ")}.`
    : `${down.length} of ${endpoints.length} SIP addresses did not answer: ${down.map((e) => e.sipUrl).join(", ")}.`;
  return { status, checks: [{ name: "sip address", status, detail }] };
}

/** Tests each SIP address (a TCP connection; addresses inside a private network are refused) and gives the verdict. No carrier account needed. */
export async function monitorSipEndpoints(sipUrls: string[], o?: { probe?: (sipUrl: string) => Promise<boolean>; now?: Date }): Promise<TrunkHealth & { checkedAt: string }> {
  const probe = o?.probe ?? probeSipEndpoint;
  const endpoints = await Promise.all(sipUrls.map(async (sipUrl) => ({ sipUrl, reachable: await probe(sipUrl).catch(() => false) })));
  return { ...computeEndpointHealth(endpoints), checkedAt: (o?.now ?? new Date()).toISOString() };
}
