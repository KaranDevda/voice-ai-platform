"use client";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardBody, CardHeader } from "./ui/card";
import { Field, Input, Textarea } from "./ui/form";
import { useRequired } from "./ui/required";
import { titleCase } from "@/lib/utils";
import { T, Tf } from "./t";

interface Sequence {
  id: string;
  name: string;
  status: string;
  steps: { delayMin: number; body: string }[];
  counts: Record<string, number>;
  stepProgress: { step: number; queued: number; sent: number; failed: number; waiting: number; replies: number; responseRate: number }[];
  stepTrackingEnabled: boolean;
  outcomes: { repliedLeads: number; calledAfterReply: number; advancedAfterReply: number; converted: number };
  messageCounts: Record<string, number>;
}
interface Step { delayMin: number; body: string; channel?: "sms" | "whatsapp" | "email"; waTemplate?: string; subject?: string }
const wait = (m: number) => (m === 0 ? "right away" : m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? "" : "s"} later` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"} later` : `${m} min later`);

/** Build a multi-step text follow-up, enrol people by tag, and pause, resume or stop it. */
export function SequencesAdmin({ sequences }: { sequences: Sequence[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<Step[]>([{ delayMin: 0, body: "" }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [enrol, setEnrol] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const setStep = (i: number, p: Partial<Step>) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...p } : x)));

  const req = useRequired([["Sequence name", !name.trim()], ["Message text for every step", steps.some((s) => !s.body.trim())], ["E-mail subject for every e-mail step", steps.some((s) => s.channel === "email" && !s.subject?.trim())]]);
  async function create(e: FormEvent) {
    e.preventDefault();
    if (!req.ok()) return;
    setBusy(true); setError("");
    const res = await fetch("/api/sequences", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, steps }) });
    setBusy(false);
    const b = await res.json().catch(() => ({}));
    if (!res.ok) return setError(b.message ?? b.issues?.[0]?.message ?? b.error ?? "Could not create the sequence");
    setName(""); setSteps([{ delayMin: 0, body: "" }]);
    router.refresh();
  }

  async function post(id: string, body: unknown, ok?: (b: any) => string) {
    setError(""); setNote("");
    const res = await fetch(`/api/sequences/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) setError(b.message ?? b.error ?? "That did not work"); else if (ok) setNote(ok(b));
    router.refresh();
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader title="New sequence" description="Each step is a text. The wait is counted from the step before (from enrolling, for the first)." />
        <CardBody>
          <form onSubmit={create} className="grid gap-4">
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required /></Field>
            {steps.map((s, i) => (
              <div key={i} className="grid gap-2 rounded-md border border-border p-3">
                <div className="flex items-center justify-between text-sm font-medium"><T>Step</T> {i + 1} <span className="font-normal text-muted-foreground">{wait(s.delayMin)}</span></div>
                <Textarea rows={2} value={s.body} onChange={(e) => setStep(i, { body: e.target.value })} maxLength={1000} placeholder="Message" required />
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field label="Send by"><select value={s.channel ?? "sms"} onChange={(e) => setStep(i, { channel: e.target.value as "sms" | "whatsapp" | "email" })} className="h-9 rounded-md border border-border bg-background px-2 text-sm"><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option><option value="email">E-mail</option></select></Field>
                  {s.channel === "email" && <Field label="E-mail subject" hint="Replies to it are saved on the lead."><Input value={s.subject ?? ""} onChange={(e) => setStep(i, { subject: e.target.value })} maxLength={150} /></Field>}
                  {s.channel === "whatsapp" && <Field label="WhatsApp template name" hint="The approved template in Meta, e.g. call_follow_up (one variable). Leave empty only for people who wrote to you in the last 24 hours."><Input value={s.waTemplate ?? ""} onChange={(e) => setStep(i, { waTemplate: e.target.value })} maxLength={200} /></Field>}
                  <Field label="Wait (minutes)"><Input type="number" min={0} max={43200} value={s.delayMin} onChange={(e) => setStep(i, { delayMin: Number(e.target.value) })} /></Field>
                  {steps.length > 1 && <div className="flex items-end"><Button type="button" size="sm" variant="outline" onClick={() => setSteps((x) => x.filter((_, j) => j !== i))}>Remove step</Button></div>}
                </div>
              </div>
            ))}
            <div className="flex gap-2">
              {steps.length < 10 && <Button type="button" variant="outline" onClick={() => setSteps((x) => [...x, { delayMin: 1440, body: "" }])}>Add a step</Button>}
              {req.note}<Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create sequence"}</Button>
            </div>
          </form>
          {error && <p role="alert" className="mt-3 text-sm text-danger"><T>{error}</T></p>}
          {note && <p role="status" className="mt-3 text-sm text-success"><T>{note}</T></p>}
        </CardBody>
      </Card>

      {sequences.map((q) => (
        <Card key={q.id}>
          <CardHeader title={q.name} description={`${q.steps.length} step${q.steps.length === 1 ? "" : "s"} · active ${q.counts.active ?? 0} · paused ${q.counts.paused ?? 0} · all steps queued ${q.counts.completed ?? 0} · stopped ${q.counts.stopped ?? 0}`} action={<Badge tone={q.status === "active" ? "success" : "neutral"}>{titleCase(q.status)}</Badge>} />
          <CardBody className="grid gap-3">
            <div className="text-xs text-muted-foreground" aria-label="Sequence message outcomes">
              <T>Messages:</T> {q.messageCounts.sent ?? 0} <T>sent ·</T> {q.messageCounts.failed ?? 0} <T>failed ·</T> {q.messageCounts.queued ?? 0} <T>queued ·</T> {q.messageCounts.sending ?? 0} <T>sending</T>
            </div>
            <div className="text-xs text-muted-foreground" aria-label="Sequence conversion">
              <T>Outcomes:</T> {q.outcomes.repliedLeads} <T>contacts replied ·</T> {q.outcomes.calledAfterReply} <T>called afterwards ·</T> <Tf text="{n} moved to interested, callback or won ·" vars={{ n: q.outcomes.advancedAfterReply }} /> {q.outcomes.converted} <T>converted</T>
            </div>
            <ol className="list-decimal ps-5 text-sm">{q.steps.map((s, i) => {
              const progress = q.stepProgress[i];
              return <li key={i}><span className="text-muted-foreground">{wait(s.delayMin)} <T>· queued</T> {progress?.queued ?? 0} <T>· sent</T> {progress?.sent ?? 0} <T>· failed</T> {progress?.failed ?? 0} <T>· waiting</T> {progress?.waiting ?? 0} <T>· replies</T> {progress?.replies ?? 0} <T>· response rate</T> {progress?.responseRate ?? 0}%:</span> {s.body}</li>;
            })}</ol>
            {q.stepTrackingEnabled
              ? <p className="text-xs text-muted-foreground"><T>Per-step delivery counts cover texts queued after the step-tracking update; older texts are included in the overall totals above.</T></p>
              : <p role="status" className="text-xs text-warning"><T>Per-step delivery details are unavailable until migration 0036 is applied. Overall sequence totals are still shown.</T></p>}
            {q.status === "active" && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-48 flex-1"><Field label="Enrol everyone with tags"><Input value={enrol[q.id] ?? ""} onChange={(e) => setEnrol((x) => ({ ...x, [q.id]: e.target.value }))} placeholder="diwali, vip" /></Field></div>
                <Button size="sm" disabled={!(enrol[q.id] ?? "").trim()} onClick={() => void post(q.id, { enrollTags: (enrol[q.id] ?? "").split(/[,;|]/).map((t) => t.trim()).filter(Boolean) }, (b) => `Enrolled ${b.added}${b.alreadyIn ? `, ${b.alreadyIn} were already in` : ""}.`)}>Enrol</Button>
                <Button size="sm" variant="outline" onClick={() => void post(q.id, { action: "pause" })}>Pause all</Button>
                <Button size="sm" variant="outline" onClick={() => void post(q.id, { action: "resume" })}>Resume all</Button>
                <Button size="sm" variant="outline" onClick={() => { if (confirm("Stop everyone in this sequence? They will get no more texts from it.")) void post(q.id, { action: "stop" }); }}>Stop all</Button>
                <Button size="sm" variant="outline" onClick={() => { if (confirm("Archive this sequence? It stops everyone in it.")) void post(q.id, { action: "archive" }); }}>Archive</Button>
              </div>
            )}
          </CardBody>
        </Card>
      ))}
    </div>
  );
}
