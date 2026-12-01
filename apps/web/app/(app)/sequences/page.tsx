import { listCampaigns, listPostCallRules, listSequences } from "@voiceai/db";
import { PostCallRules } from "@/components/post-call-rules";
import { Forbidden } from "@/components/forbidden";
import { SequencesAdmin } from "@/components/sequences-admin";
import { PageHeader } from "@/components/ui/page-header";
import { allowed, requirePageUser } from "@/lib/page-auth";
import { getDb } from "@/lib/server";

export default async function SequencesPage() {
  const user = await requirePageUser();
  const rows = await allowed(() => listSequences(getDb(), user));
  if (!rows) return <Forbidden />;
  const rules = (await allowed(() => listPostCallRules(getDb(), user))) ?? [];
  const campaigns = ((await allowed(() => listCampaigns(getDb(), user))) ?? []).filter((c) => ["scheduled", "running", "paused"].includes(c.status));
  return (
    <>
      <PageHeader title="Follow-up sequences" description="A series of texts sent automatically, each some time after the one before. A person who replies STOP, or is on Do Not Disturb, is taken out." />
      <div className="mb-6"><PostCallRules sequences={rows.filter((s) => s.status === "active").map((s) => ({ id: s.id, name: s.name }))} campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))} rules={rules} /></div>
      <SequencesAdmin sequences={rows.map((s) => ({ id: s.id, name: s.name, status: s.status, steps: s.steps, counts: s.counts, stepProgress: s.stepProgress, stepTrackingEnabled: s.stepTrackingEnabled, outcomes: s.outcomes, messageCounts: s.messageCounts }))} />
    </>
  );
}
