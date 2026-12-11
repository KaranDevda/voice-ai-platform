"use client";

import { FileDrop } from "./ui/file-drop";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardBody, CardHeader } from "./ui/card";
import { Field, Input, Select, Textarea } from "./ui/form";
import { useRequired } from "./ui/required";
import { Table, Td, Th, Tr } from "./ui/table";
import { formatDateTime, titleCase } from "@/lib/utils";
import { T, Tf, useLang } from "./t";

interface Counts { pending: number; calling: number; done: number; failed: number; skipped: number }
interface Campaign { id: string; name: string; status: string; language: string; callerId: string | null; aiModel: "default" | "openrouter" | null; openrouterModel: string | null; agentProfileId: string | null; startAt: string | null; maxConcurrent: number; maxAttempts: number; retryDelayMin: number; counts: Counts; total: number; connected: number; mode: "ai" | "audio"; audioName: string | null; detectMachines: boolean; variants: { variant: number; text: string; people: number; reached: number }[] }
type Action = "start" | "pause" | "resume" | "cancel";
const TONE: Record<string, "success" | "danger" | "neutral" | "warning"> = { running: "success", completed: "neutral", cancelled: "danger", paused: "warning", scheduled: "neutral", draft: "neutral" };

/** Create campaigns and run them: start, pause, resume, cancel, with the live count of who is waiting, ringing, done or failed. */
interface HourStat { hourIst: number; attempts: number; answered: number; rate: number }
interface Timing { totalAttempts: number; days: number; minAttempts: number; best: HourStat[]; hours: HourStat[] }
const hourText = (h: number) => `${String(h).padStart(2, "0")}:00`;
interface CampaignTemplate { id: string; name: string; language: "en" | "hi" | "en-hi"; tags: string[]; callerId: string | null; aiModel: "default" | "openrouter" | null; openrouterModel: string | null; agentProfileId: string | null; autoSchedule: boolean; maxConcurrent: number; maxAttempts: number; retryDelayMin: number; detectMachines: boolean; mode: "ai" | "audio"; openingVariants: string[] }
interface AgentProfile { id: string; name: string; instructions: string; knowledgeText: string }
/** The next time it is `hourIst`:00 in India, as the local "YYYY-MM-DDTHH:mm" a datetime-local field wants. */
function nextAtIst(hourIst: number): string {
  const now = new Date(), istNow = new Date(now.getTime() + 330 * 60_000);
  let t = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), hourIst) - 330 * 60_000;
  if (t < now.getTime() + 5 * 60_000) t += 86_400_000;
  const d = new Date(t), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function CampaignsAdmin({ campaigns, timing, templates, callerIds, agentProfiles }: { campaigns: Campaign[]; timing: Timing | null; templates: CampaignTemplate[]; callerIds: string[]; agentProfiles: AgentProfile[] }) {
  const lang = useLang();
  const router = useRouter();
  const [name, setName] = useState("");
  const [tags, setTags] = useState("");
  const [language, setLanguage] = useState("en-hi");
  const [callerId, setCallerId] = useState("");
  const [aiModel, setAiModel] = useState<"inherit" | "default" | "openrouter">("inherit");
  const [openrouterModel, setOpenrouterModel] = useState("openai/gpt-4o-mini");
  const [agentProfileId, setAgentProfileId] = useState("");
  const [autoSchedule, setAutoSchedule] = useState(false);
  const [startAt, setStartAt] = useState("");
  const [concurrent, setConcurrent] = useState(2);
  const [attempts, setAttempts] = useState(2);
  const [retry, setRetry] = useState(60);
  const [machines, setMachines] = useState(true);
  const [mode, setMode] = useState<"ai" | "audio">("ai");
  const [file, setFile] = useState<File | null>(null);
  const [variants, setVariants] = useState(["", "", ""]);
  const [templateName, setTemplateName] = useState("");
  const [templateMessage, setTemplateMessage] = useState("");
  const [templateBusy, setTemplateBusy] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [profileInstructions, setProfileInstructions] = useState("");
  const [profileKnowledge, setProfileKnowledge] = useState("");
  const [profileBusy, setProfileBusy] = useState(false);
  const [editingProfile, setEditingProfile] = useState<AgentProfile | null>(null);
  const [profileUpdateBusy, setProfileUpdateBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = campaigns.some((c) => c.status === "running");

  function applyTemplate(id: string) {
    const t = templates.find((item) => item.id === id);
    if (!t) return;
    setTags(t.tags.join(", ")); setLanguage(t.language); setCallerId(callerIds.includes(t.callerId ?? "") ? t.callerId! : ""); setAutoSchedule(t.autoSchedule && !!timing?.best[0]); setConcurrent(t.maxConcurrent); setAttempts(t.maxAttempts); setRetry(t.retryDelayMin);
    setAiModel(t.aiModel ?? "inherit"); setOpenrouterModel(t.openrouterModel ?? "openai/gpt-4o-mini"); setAgentProfileId(agentProfiles.some((p) => p.id === t.agentProfileId) ? t.agentProfileId! : "");
    setMachines(t.detectMachines); setMode(t.mode); setVariants([...t.openingVariants, ...Array(3 - t.openingVariants.length).fill("")]);
    setStartAt("");
    setFile(null); setStartAt(""); setTemplateMessage(`Loaded “${t.name}”. Choose a new campaign name and start time.`);
  }

  const req = useRequired([["Name", !name.trim()], ["Tags", !tags.trim()], ["Recording", mode === "audio" && !file]]);
  const reqTpl = useRequired([["Template name", !templateName.trim()], ["Tags", !tags.trim()]]);
  const reqProfile = useRequired([["Profile name", !profileName.trim()], ["Instructions", !profileInstructions.trim()], ["Knowledge", !profileKnowledge.trim()]]);
  async function saveTemplate() {
    if (!reqTpl.ok()) return;
    setError(""); setTemplateMessage(""); setTemplateBusy(true);
    try {
      const res = await fetch("/api/campaigns/templates", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        name: templateName, language, tags: tags.split(/[,;|]/).map((t) => t.trim()).filter(Boolean), callerId: callerId || null, aiModel, openrouterModel: aiModel === "openrouter" ? openrouterModel : undefined, agentProfileId: mode === "ai" ? agentProfileId || null : null, autoSchedule, maxConcurrent: concurrent, maxAttempts: attempts,
        retryDelayMin: retry, detectMachines: machines, mode, openingVariants: mode === "audio" ? [] : variants.map((v) => v.trim()).filter(Boolean),
      }) });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) { setError(result.message ?? result.issues?.[0]?.message ?? result.error ?? "Could not save the template"); return; }
      setTemplateName(""); setTemplateMessage("Campaign template saved."); router.refresh();
    } catch { setError("Could not reach the server. Try again."); }
    finally { setTemplateBusy(false); }
  }

  async function createProfile(e: FormEvent) {
    e.preventDefault(); if (!reqProfile.ok()) return; setError(""); setProfileBusy(true);
    try {
      const res = await fetch("/api/agent-profiles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: profileName, instructions: profileInstructions, knowledgeText: profileKnowledge }) });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) { setError(result.message ?? result.issues?.[0]?.message ?? result.error ?? "Could not create the agent profile"); return; }
      setProfileName(""); setProfileInstructions(""); setProfileKnowledge("");
      setAgentProfileId(result.id); router.refresh();
    } catch { setError("Could not reach the server. Try again."); }
    finally { setProfileBusy(false); }
  }

  async function updateProfile(e: FormEvent) {
    e.preventDefault();
    if (!editingProfile) return;
    setError(""); setProfileUpdateBusy(true);
    try {
      const res = await fetch(`/api/agent-profiles/${editingProfile.id}`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: editingProfile.name, instructions: editingProfile.instructions, knowledgeText: editingProfile.knowledgeText }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) { setError(result.message ?? result.issues?.[0]?.message ?? result.error ?? "Could not update the agent profile"); return; }
      setEditingProfile(null); router.refresh();
    } catch { setError("Could not reach the server. Try again."); }
    finally { setProfileUpdateBusy(false); }
  }

  function editProfile(profile: AgentProfile) {
    setError(""); setEditingProfile({ ...profile });
  }

  async function deleteProfile(id: string) {
    if (!confirm("Delete this agent profile? Profiles used by campaigns or templates cannot be deleted.")) return;
    const res = await fetch(`/api/agent-profiles/${id}`, { method: "DELETE" });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) { setError(result.message ?? result.error ?? "Could not delete the agent profile"); return; }
    if (agentProfileId === id) setAgentProfileId("");
    if (editingProfile?.id === id) setEditingProfile(null);
    router.refresh();
  }

  async function deleteTemplate(id: string) {
    if (!confirm("Delete this campaign template? Existing campaigns will not change.")) return;
    const res = await fetch(`/api/campaigns/templates/${id}`, { method: "DELETE" });
    if (!res.ok) { const result = await res.json().catch(() => ({})); setError(result.message ?? result.error ?? "Could not delete the template"); }
    else router.refresh();
  }

  useEffect(() => { if (!live) return; const t = setInterval(() => router.refresh(), 5000); return () => clearInterval(t); }, [live, router]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!req.ok()) return;
    setBusy(true); setError("");
    const res = await fetch("/api/campaigns", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      name, language, callerId: callerId || null, aiModel, openrouterModel: aiModel === "openrouter" ? openrouterModel : undefined, agentProfileId: mode === "ai" ? agentProfileId || null : null, autoSchedule, tags: tags.split(/[,;|]/).map((t) => t.trim()).filter(Boolean), startAt: !autoSchedule && startAt ? new Date(startAt).toISOString() : undefined,
      maxConcurrent: concurrent, maxAttempts: attempts, retryDelayMin: retry, detectMachines: machines, mode, openingVariants: mode === "audio" ? [] : variants.map((v) => v.trim()).filter(Boolean),
    }) });
    setBusy(false);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setError(body.message ?? body.issues?.[0]?.message ?? body.error ?? "Could not create the campaign");
    if (mode === "audio" && file) {
      const up = await fetch(`/api/campaigns/${body.id}/audio`, { method: "POST", headers: { "x-file-name": encodeURIComponent(file.name) }, body: file });
      if (!up.ok) setError(`The campaign was created, but the recording was not saved: ${((await up.json().catch(() => ({}))) as { message?: string }).message ?? "try again from the list below"}`);
    }
    setName(""); setTags(""); setStartAt(""); setAutoSchedule(false); setVariants(["", "", ""]); setFile(null); setAgentProfileId("");
    router.refresh();
  }

  async function act(id: string, action: Action) {
    if (action === "cancel" && !confirm("Cancel this campaign? Everyone still waiting will not be called.")) return;
    setError("");
    const res = await fetch(`/api/campaigns/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
    if (!res.ok) setError(((await res.json().catch(() => ({}))) as { message?: string }).message ?? "That did not work");
    router.refresh();
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader title="New campaign" description="Calls everyone who has one of these tags (add tags when you import contacts on the Leads page). Nobody is called until you press Start, or the start time arrives." />
        <CardBody>
          <form onSubmit={create} className="grid gap-3 md:grid-cols-3">
            {templates.length > 0 && <Field label="Use a saved template"><Select defaultValue="" onChange={(e) => applyTemplate(e.target.value)}><option value=""><T>Start from scratch…</T></option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>}
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required /></Field>
            <Field label="Tags" hint="Comma separated, e.g. diwali, vip"><Input value={tags} onChange={(e) => setTags(e.target.value)} required /></Field>
            <Field label="What it does" hint={mode === "audio" ? "Plays your recording, then hangs up" : "An AI conversation"}><Select value={mode} onChange={(e) => setMode(e.target.value as "ai" | "audio")}><option value="ai"><T>AI conversation</T></option><option value="audio"><T>Play a recording</T></option></Select></Field>
            {mode === "audio" && <Field label="Recording (MP3 or WAV, up to 5 MB)"><FileDrop accept=".mp3,.wav,audio/mpeg,audio/wav" ariaLabel="Recording file" label="Click to upload a recording or drag it here" hint="MP3 or WAV, up to 5 MB" onFile={(f) => setFile(f)} /></Field>}
            <Field label="Language"><Select value={language} onChange={(e) => setLanguage(e.target.value)}><option value="en-hi"><T>Hindi + English</T></option><option value="hi"><T>Hindi</T></option><option value="en"><T>English</T></option></Select></Field>
            {mode === "ai" && <Field label="AI model" hint={aiModel === "inherit" ? "Uses the model selected in AI settings." : aiModel === "default" ? "Uses the configured AskG1 service." : "Requires OPENROUTER_API_KEY on the voice server."}><Select value={aiModel} onChange={(e) => setAiModel(e.target.value as typeof aiModel)}><option value="inherit"><T>Use AI settings</T></option><option value="default"><T>AskG1</T></option><option value="openrouter"><T>OpenRouter</T></option></Select></Field>}
            {mode === "ai" && aiModel === "openrouter" && <Field label="OpenRouter model ID" hint="Example: openai/gpt-4o-mini"><Input value={openrouterModel} onChange={(e) => setOpenrouterModel(e.target.value)} maxLength={100} required pattern="[a-zA-Z0-9][a-zA-Z0-9._-]*/[a-zA-Z0-9][a-zA-Z0-9._:-]*" /></Field>}
            {mode === "ai" && <Field label="AI agent profile" hint="Choose this agent’s own instructions and knowledge, or inherit organisation settings."><Select value={agentProfileId} onChange={(e) => setAgentProfileId(e.target.value)}><option value=""><T>Use organisation settings</T></option>{agentProfiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
            <Field label="Caller ID" hint={callerIds.length ? "Choose an assigned voice number, or use the server default." : "No voice numbers are assigned yet; using the server default."}><Select value={callerId} onChange={(e) => setCallerId(e.target.value)}><option value=""><T>Default caller ID</T></option>{callerIds.map((number) => <option key={number} value={number}>{number}</option>)}</Select></Field>
            <label className="flex items-center gap-2 text-sm md:col-span-3"><input type="checkbox" checked={autoSchedule} disabled={!timing?.best[0]} onChange={(e) => { setAutoSchedule(e.target.checked); if (e.target.checked) setStartAt(""); }} /> <T>Schedule automatically at the best historical answer hour</T>{timing?.best[0] ? ` (${hourText(timing.best[0].hourIst)} India time)` : ""}</label>
            {!timing?.best[0] && <p className="text-xs text-muted-foreground md:col-span-3"><Tf text="Automatic scheduling unlocks after at least {n} outbound calls have been made in one calling hour." vars={{ n: timing?.minAttempts ?? 8 }} /></p>}
            {autoSchedule && timing?.best[0] ? (
              <Field label="Automatic start" hint="The campaign will be scheduled for the next occurrence of this hour, at least five minutes from now."><p className="rounded-md bg-muted px-3 py-2 text-sm">{hourText(timing.best[0].hourIst)} <T>India time ·</T> {Math.round(timing.best[0].rate * 100)}<T>% answered from</T> {timing.best[0].attempts} <T>past calls</T></p></Field>
            ) : (
              <Field label="Start at (optional)" hint="Leave empty to start it yourself"><Input type="datetime-local" value={startAt} onChange={(e) => { setStartAt(e.target.value); setAutoSchedule(false); }} />
                {timing?.best[0] && <button type="button" className="mt-1 text-xs text-primary underline" onClick={() => setStartAt(nextAtIst(timing.best[0]!.hourIst))}><T>Use the best time:</T> {hourText(timing.best[0].hourIst)} <T>India time</T></button>}
              </Field>
            )}
            <Field label="Calls at once" hint="1 to 20"><Input type="number" min={1} max={20} value={concurrent} onChange={(e) => setConcurrent(Number(e.target.value))} /></Field>
            <Field label="Tries per person" hint="1 to 5"><Input type="number" min={1} max={5} value={attempts} onChange={(e) => setAttempts(Number(e.target.value))} /></Field>
            <Field label="Minutes between tries" hint="5 to 1440"><Input type="number" min={5} max={1440} value={retry} onChange={(e) => setRetry(Number(e.target.value))} /></Field>
            <label className="flex items-center gap-2 text-sm md:col-span-3"><input type="checkbox" checked={machines} onChange={(e) => setMachines(e.target.checked)} /> <T>Hang up when an answering machine picks up, and try again later</T></label>
            {mode === "ai" && <div className="md:col-span-3 grid gap-2">
              <p className="text-sm font-medium"><T>A/B test (optional): up to 3 opening lines</T> <span className="font-normal text-muted-foreground"><T>— each person hears one; the AI and recording notice is always said first. Use at least two.</T></span></p>
              {variants.map((v, i) => <Input key={i} value={v} maxLength={300} placeholder={`Opening line ${"ABC"[i]}`} onChange={(e) => setVariants((all) => all.map((x, j) => (j === i ? e.target.value : x)))} />)}
            </div>}
            {req.note}<div className="flex items-end"><Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create campaign"}</Button></div>
            <div className="flex flex-wrap items-end gap-2 md:col-span-3">
              <div className="min-w-56 flex-1"><Field label="Template name" hint="Saving the same name updates that template"><Input value={templateName} onChange={(e) => setTemplateName(e.target.value)} maxLength={120} /></Field></div>
              {reqTpl.note}<Button type="button" variant="outline" disabled={templateBusy} onClick={() => void saveTemplate()}>{templateBusy ? "Saving…" : "Save settings as template"}</Button>
            </div>
          </form>
          {error && <p role="alert" className="mt-3 text-sm text-danger"><T>{error}</T></p>}
          {templateMessage && <p role="status" className="mt-3 text-sm text-success">{templateMessage}</p>}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="AI agent profiles" description="Create reusable campaign agents with their own instructions and knowledge. Editing a profile changes future calls that use it." />
        <CardBody className="grid gap-4">
          <form onSubmit={createProfile} className="grid gap-3 md:grid-cols-2">
            <Field label="Profile name"><Input value={profileName} onChange={(e) => setProfileName(e.target.value)} maxLength={80} required /></Field>
            <div className="md:col-span-2"><Field label="Instructions" hint="How this agent should behave (up to 6000 characters)"><Textarea value={profileInstructions} onChange={(e) => setProfileInstructions(e.target.value)} maxLength={6000} rows={4} required /></Field></div>
            <div className="md:col-span-2"><Field label="Knowledge" hint="Facts this agent may use (up to 12000 characters)"><Textarea value={profileKnowledge} onChange={(e) => setProfileKnowledge(e.target.value)} maxLength={12000} rows={5} required /></Field></div>
            {reqProfile.note}<div><Button type="submit" disabled={profileBusy}>{profileBusy ? "Saving…" : "Create agent profile"}</Button></div>
          </form>
          {agentProfiles.length > 0 && <div className="grid gap-3 text-sm">{agentProfiles.map((p) => (
            <div key={p.id} className="grid gap-2 border-t border-border pt-2">
              <div className="flex items-center justify-between gap-3">
                <span>{p.name}</span>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => editProfile(p)}>Edit</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void deleteProfile(p.id)}>Delete</Button>
                </div>
              </div>
              {editingProfile?.id === p.id && (
                <form onSubmit={updateProfile} className="grid gap-3 md:grid-cols-2">
                  <Field label="Profile name"><Input value={editingProfile.name} onChange={(e) => setEditingProfile({ ...editingProfile, name: e.target.value })} maxLength={80} required /></Field>
                  <div className="md:col-span-2"><Field label="Instructions"><Textarea value={editingProfile.instructions} onChange={(e) => setEditingProfile({ ...editingProfile, instructions: e.target.value })} maxLength={6000} rows={4} required /></Field></div>
                  <div className="md:col-span-2"><Field label="Knowledge"><Textarea value={editingProfile.knowledgeText} onChange={(e) => setEditingProfile({ ...editingProfile, knowledgeText: e.target.value })} maxLength={12000} rows={5} required /></Field></div>
                  <div className="flex gap-2">
                    <Button type="submit" disabled={profileUpdateBusy || !editingProfile.name.trim() || !editingProfile.instructions.trim() || !editingProfile.knowledgeText.trim()}>{profileUpdateBusy ? "Saving…" : "Save changes"}</Button>
                    <Button type="button" variant="outline" disabled={profileUpdateBusy} onClick={() => setEditingProfile(null)}>Cancel</Button>
                  </div>
                </form>
              )}
            </div>
          ))}</div>}
        </CardBody>
      </Card>

      {templates.length > 0 && <Card>
        <CardHeader title="Saved campaign templates" description="Templates reuse tags and call settings; each campaign gets a fresh audience snapshot and schedule." />
        <CardBody className="grid gap-2 text-sm">{templates.map((t) => <div key={t.id} className="flex flex-wrap items-center justify-between gap-2"><span><span className="font-medium">{t.name}</span> <span className="text-muted-foreground">{t.tags.join(", ")} · <T>{t.mode === "audio" ? "audio" : t.language}</T> · <T>{t.aiModel === "openrouter" ? `OpenRouter ${t.openrouterModel}` : t.aiModel === "default" ? "AskG1" : "AI settings model"}</T> · <T>{t.callerId ?? "default caller ID"}</T> · <T>{t.autoSchedule ? "auto best time" : "manual start"}</T> · {t.maxConcurrent} <T>at once</T></span></span><Button size="sm" variant="outline" onClick={() => void deleteTemplate(t.id)}>Delete</Button></div>)}</CardBody>
      </Card>}

      {timing && (
        <Card>
          <CardHeader title="Best time to call" description={timing.totalAttempts === 0 ? "No outbound calls in the last 90 days yet." : `Share of outbound calls that were answered, by hour (India time), from ${timing.totalAttempts} calls in the last ${timing.days} days.`} />
          <CardBody className="grid gap-3">
            {timing.best.length > 0
              ? <p className="text-sm"><T>Best hours:</T> {timing.best.map((h) => `${hourText(h.hourIst)} (${Math.round(h.rate * 100)}% answered, ${h.attempts} calls)`).join(" · ")}</p>
              : <p className="text-sm text-muted-foreground"><Tf text="Not enough calls yet to say (at least {n} in an hour)." vars={{ n: timing.minAttempts }} /></p>}
            {timing.hours.length > 0 && (
              <div className="grid gap-1" role="img" aria-label="Answer rate by hour of the day">
                {timing.hours.map((h) => (
                  <div key={h.hourIst} className="grid grid-cols-[3rem_1fr_9rem] items-center gap-2 text-xs">
                    <span className="tabular-nums text-muted-foreground">{hourText(h.hourIst)}</span>
                    <span className="h-2 rounded bg-muted"><span className="block h-2 rounded bg-primary" style={{ width: `${Math.round(h.rate * 100)}%` }} /></span>
                    <span className="tabular-nums text-muted-foreground">{Math.round(h.rate * 100)}<T>% of</T> {h.attempts}</span>
                  </div>
                ))}
              </div>
            )}
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader title="Your campaigns" description={live ? "Updating every few seconds" : undefined} />
        {campaigns.length === 0 ? <CardBody><p className="text-sm text-muted-foreground"><T>No campaigns yet.</T></p></CardBody> : (
          <Table>
            <thead><tr><Th>Campaign</Th><Th>Status</Th><Th>People</Th><Th>Waiting</Th><Th>Ringing</Th><Th>Done</Th><Th>Connected</Th><Th>Failed</Th><Th>Skipped</Th><Th> </Th></tr></thead>
            <tbody>
              {campaigns.map((c) => (
                <Tr key={c.id}>
                  <Td className="font-medium">{c.name}<div className="text-xs font-normal text-muted-foreground">{titleCase(c.language)} · <T>{c.mode === "audio" ? "recorded audio" : c.aiModel === "openrouter" ? `OpenRouter ${c.openrouterModel}` : c.aiModel === "default" ? "AskG1" : "AI settings model"}</T>{c.agentProfileId ? ` · agent: ${agentProfiles.find((p) => p.id === c.agentProfileId)?.name ?? "saved profile"}` : ""} · <T>{c.callerId ?? "default caller ID"}</T> · {c.maxConcurrent} <T>at once ·</T> {c.maxAttempts} <T>tries</T>{c.startAt ? ` · starts ${formatDateTime(c.startAt, lang)}` : ""}<T>{c.mode === "audio" ? " · plays a recording" : ""}</T><T>{c.detectMachines ? " · hangs up on answering machines" : ""}</T></div>
                    {c.mode === "audio" && <div className="mt-1 text-xs font-normal text-muted-foreground"><T>{c.audioName ? `Recording: ${c.audioName}` : "No recording yet: upload one before starting."}</T>{["draft", "scheduled", "paused"].includes(c.status) && <> <label className="cursor-pointer text-primary underline"><T>{c.audioName ? "Replace" : "Upload"}</T><input type="file" className="sr-only" accept=".mp3,.wav,audio/mpeg,audio/wav" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setError(""); const up = await fetch(`/api/campaigns/${c.id}/audio`, { method: "POST", headers: { "x-file-name": encodeURIComponent(f.name) }, body: f }); if (!up.ok) setError(((await up.json().catch(() => ({}))) as { message?: string }).message ?? "Could not save the recording"); router.refresh(); }} /></label></>}</div>}
                    {c.variants.length > 0 && <ul className="mt-1 text-xs font-normal text-muted-foreground">{c.variants.map((v) => <li key={v.variant}>{"ABC"[v.variant - 1]}: {v.reached} <T>of</T> {v.people} <T>reached (</T>{v.people ? Math.round((100 * v.reached) / v.people) : 0}%) — “{v.text.slice(0, 50)}{v.text.length > 50 ? "…" : ""}”</li>)}</ul>}</Td>
                  <Td><Badge tone={TONE[c.status] ?? "neutral"}>{titleCase(c.status)}</Badge></Td>
                  <Td>{c.total}</Td><Td>{c.counts.pending}</Td><Td>{c.counts.calling}</Td><Td>{c.counts.done}</Td><Td>{c.connected}</Td><Td>{c.counts.failed}</Td><Td>{c.counts.skipped}</Td>
                  <Td className="text-end whitespace-nowrap">
                    {(c.status === "draft" || c.status === "scheduled") && <Button size="sm" onClick={() => void act(c.id, "start")}>Start</Button>}
                    {c.status === "running" && <Button size="sm" variant="outline" onClick={() => void act(c.id, "pause")}>Pause</Button>}
                    {c.status === "paused" && <Button size="sm" onClick={() => void act(c.id, "resume")}>Resume</Button>}{" "}
                    {["draft", "scheduled", "running", "paused"].includes(c.status) && <Button size="sm" variant="outline" onClick={() => void act(c.id, "cancel")}>Cancel</Button>}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
