"use client";
import { useState } from "react";
import { Card, CardBody, CardHeader } from "./ui/card";
import { Field, Select } from "./ui/form";

const ROWS: { status: string; label: string }[] = [
  { status: "interested", label: "Interested" },
  { status: "callback_requested", label: "Callback requested" },
  { status: "contacted", label: "Contacted" },
  { status: "not_interested", label: "Not interested" },
];
const WAITS: { min: number; label: string }[] = [
  { min: 60, label: "1 hour" }, { min: 240, label: "4 hours" }, { min: 1440, label: "1 day" },
  { min: 2880, label: "2 days" }, { min: 10080, label: "7 days" }, { min: 43200, label: "30 days" },
];
interface Rule { sequenceId: string; recallCampaignId: string; recallAfterMin: number }

/** "After a call": for each outcome, a text sequence to start and/or a call again after a wait. Saves as you pick. */
export function PostCallRules({ sequences, campaigns, rules }: {
  sequences: { id: string; name: string }[]; campaigns: { id: string; name: string }[];
  rules: { status: string; sequenceId: string | null; recallCampaignId: string | null; recallAfterMin: number | null }[];
}) {
  const [chosen, setChosen] = useState<Record<string, Rule>>(Object.fromEntries(rules.map((r) => [r.status, { sequenceId: r.sequenceId ?? "", recallCampaignId: r.recallCampaignId ?? "", recallAfterMin: r.recallAfterMin ?? 1440 }])));
  const [note, setNote] = useState("");
  const get = (s: string): Rule => chosen[s] ?? { sequenceId: "", recallCampaignId: "", recallAfterMin: 1440 };
  async function change(status: string, patch: Partial<Rule>) {
    const next = { ...get(status), ...patch };
    setNote("");
    const res = await fetch("/api/post-call-rules", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ status, sequenceId: next.sequenceId || null, recallCampaignId: next.recallCampaignId || null, recallAfterMin: next.recallCampaignId ? next.recallAfterMin : null }) });
    if (!res.ok) { const b = await res.json().catch(() => ({})); setNote(b.message ?? "Could not save this rule"); return; }
    setChosen((c) => ({ ...c, [status]: next }));
    setNote("Saved.");
  }
  return (
    <Card>
      <CardHeader title="After a call" description="When the AI finishes a call and marks the lead with one of these outcomes, it can start a text sequence and/or call the lead again after a wait. Leads on Do Not Disturb or without consent are skipped, and nobody is called again automatically more than 3 times." />
      <CardBody>
        <div className="grid gap-5">
          {ROWS.map((r) => {
            const v = get(r.status);
            return (
              <div key={r.status} className="grid gap-3 sm:grid-cols-3">
                <Field label={`${r.label}: text sequence`}>
                  <Select value={v.sequenceId} onChange={(e) => void change(r.status, { sequenceId: e.target.value })} aria-label={`Sequence for ${r.label}`}>
                    <option value="">No texts</option>
                    {sequences.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                </Field>
                <Field label="Call again in campaign">
                  <Select value={v.recallCampaignId} onChange={(e) => void change(r.status, { recallCampaignId: e.target.value })} aria-label={`Campaign to call again for ${r.label}`}>
                    <option value="">Do not call again</option>
                    {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </Field>
                <Field label="After">
                  <Select value={String(v.recallAfterMin)} disabled={!v.recallCampaignId} onChange={(e) => void change(r.status, { recallAfterMin: Number(e.target.value) })} aria-label={`Wait before calling again for ${r.label}`}>
                    {WAITS.map((w) => <option key={w.min} value={w.min}>{w.label}</option>)}
                  </Select>
                </Field>
              </div>
            );
          })}
        </div>
        {note && <p role="status" className="mt-4 text-sm text-muted-foreground">{note}</p>}
      </CardBody>
    </Card>
  );
}
