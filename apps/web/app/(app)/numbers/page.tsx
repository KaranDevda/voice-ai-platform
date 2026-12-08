import { listMyNumbers, listMyTrunks } from "@voiceai/db";
import { Forbidden } from "@/components/forbidden";
import { NumbersPanel } from "@/components/numbers-panel";
import { SipMonitorPanel } from "@/components/sip-monitor-panel";
import { TrunksPanel } from "@/components/trunks-panel";
import { PageHeader } from "@/components/ui/page-header";
import { allowed, requirePageUser } from "@/lib/page-auth";
import { isTwilioConfigured } from "@/lib/providers";
import { getDb } from "@/lib/server";

export default async function NumbersPage() {
  const user = await requirePageUser();
  const data = await allowed(() => listMyNumbers(getDb(), user));
  if (!data) return <Forbidden />;
  // SIP address monitors need no carrier account; SIP trunks (BYOC) are offered on Twilio installations only.
  const all = await allowed(() => listMyTrunks(getDb(), user));
  const row = (t: NonNullable<typeof all>["trunks"][number]) => ({ ...t, lastCheckedAt: t.lastCheckedAt?.toISOString() ?? null });
  const trunks = isTwilioConfigured() && all ? { trunks: all.trunks.filter((t) => t.carrier === "twilio").map(row), numbers: all.numbers } : null;
  const monitors = (all?.trunks ?? []).filter((t) => t.carrier === "generic").map(row);
  const canManage = user.permissions.includes("org_settings.write");
  return (
    <>
      <PageHeader title="Phone numbers" description="The numbers your organisation uses, and requests for new ones." />
      <div className="grid gap-6">
        <NumbersPanel canRequest={canManage} numbers={data.numbers.map((n) => ({ ...n, assignedAt: n.assignedAt?.toISOString() ?? null }))} requests={data.requests.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))} />
        {trunks && <TrunksPanel canManage={canManage} trunks={trunks.trunks} numbers={trunks.numbers} />}
        <SipMonitorPanel canManage={canManage} monitors={monitors} />
      </div>
    </>
  );
}
