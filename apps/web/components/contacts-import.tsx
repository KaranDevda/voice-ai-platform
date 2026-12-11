"use client";

import { FileDrop } from "./ui/file-drop";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "./ui/button";
import { Card, CardBody, CardHeader } from "./ui/card";
import { Field, Input, Textarea } from "./ui/form";
import { T } from "./t";

interface Result { created: number; updated: number; skippedExisting: number; duplicatesInFile: number; problems: { row: number; reason: string }[] }
interface ContactExportFilters { q?: string; status?: string; heat?: string; sort?: string; tag?: string; consent?: string; dnd?: string }

const SUGGESTED_TAGS = ["new-lead", "hot", "follow-up", "callback", "demo", "renewal", "vip", "diwali"];
const SAMPLE_CSV = "name,phone,email,tags\nAsha Sharma,9876543210,asha@example.com,new-lead;diwali\nRahul Verma,+919812345678,,follow-up\n";

/** Read the pasted/uploaded text into a small table so the user can see Name / Phone / Email / Tags before importing. */
function previewRows(text: string) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return null;
  const delim = [",", "\t", ";"].map((d) => ({ d, n: lines[0]!.split(d).length })).sort((a, b) => b.n - a.n)[0]!.d;
  const cells = (l: string) => l.split(delim).map((c) => c.trim().replace(/^"|"$/g, ""));
  const header = cells(lines[0]!).map((h) => h.toLowerCase());
  const find = (re: RegExp) => header.findIndex((h) => re.test(h));
  const col = { name: find(/name/), phone: find(/phone|mobile|number|contact/), email: find(/mail/), tags: find(/tag/) };
  const rows = lines.slice(1).map((l) => { const c = cells(l); return { name: c[col.name] ?? "", phone: c[col.phone] ?? "", email: c[col.email] ?? "", tags: c[col.tags] ?? "" }; });
  return { hasPhone: col.phone >= 0, total: rows.length, rows: rows.slice(0, 5) };
}

/** Add a contact list: a CSV file or pasted rows, with tags that group the people (use a tag to pick who a campaign calls). */
export function ContactsImport({ canExport, exportFilters = {} }: { canExport: boolean; exportFilters?: ContactExportFilters }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);
  const [mode, setMode] = useState<"form" | "file">("form");
  const [people, setPeople] = useState([{ name: "", phone: "", email: "", tags: "" }]);
  const [tags, setTags] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportBytes, setExportBytes] = useState(0);
  const [exportMessage, setExportMessage] = useState("");
  const [importProgress, setImportProgress] = useState<{ processed: number; total: number } | null>(null);
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const filled = people.filter((p) => p.name.trim() || p.phone.trim() || p.email.trim() || p.tags.trim());
  const formText = filled.length ? ["name,phone,email,tags", ...filled.map((p) => [p.name, p.phone, p.email, p.tags.split(/[,;|]/).map((t) => t.trim()).filter(Boolean).join(";")].map((v) => q(v.trim())).join(","))].join("\n") : "";
  const sendText = mode === "form" ? formText : text;
  const missingPhone = mode === "form" && filled.some((p) => !p.phone.trim());
  const setPerson = (i: number, k: "name" | "phone" | "email" | "tags", v: string) => setPeople((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const preview = mode === "file" ? previewRows(text) : null;
  const tagList = tags.split(/[,;|]/).map((t) => t.trim()).filter(Boolean);
  function addTag(t: string) { if (!tagList.includes(t)) setTags([...tagList, t].join(", ")); }
  function downloadSample() {
    const url = URL.createObjectURL(new Blob([SAMPLE_CSV], { type: "text/csv" })), a = document.createElement("a");
    a.href = url; a.download = "contacts-sample.csv"; a.click(); URL.revokeObjectURL(url);
  }
  const hasExportFilters = Object.values(exportFilters).some(Boolean);

  async function exportContacts() {
    setExporting(true); setExportBytes(0); setExportMessage(""); setError("");
    try {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(exportFilters)) if (value) params.set(key, value);
      const query = params.toString();
      const res = await fetch(`/api/contacts/export${query ? `?${query}` : ""}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.message ?? body.error ?? "Could not export contacts"); return;
      }
      if (!res.body) throw new Error("The server did not return an export stream");
      const reader = res.body.getReader(), chunks: Uint8Array[] = [];
      let bytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); bytes += value.length; setExportBytes(bytes);
      }
      const exportBuffer = new ArrayBuffer(bytes), exportData = new Uint8Array(exportBuffer);
      let offset = 0;
      for (const chunk of chunks) { exportData.set(chunk, offset); offset += chunk.length; }
      const blob = new Blob([exportBuffer], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob), anchor = document.createElement("a");
      anchor.href = url; anchor.download = `contacts-${new Date().toISOString().slice(0, 10)}.csv`; anchor.click(); URL.revokeObjectURL(url);
      setExportMessage(`Export downloaded (${Math.ceil(bytes / 1024)} KB).`);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not export contacts"); }
    finally { setExporting(false); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (missingPhone) { setTried(true); return; }
    setBusy(true); setError(""); setResult(null); setImportProgress({ processed: 0, total: 0 });
    try {
      const res = await fetch("/api/contacts/import", { method: "POST", headers: { "content-type": "application/json", accept: "application/x-ndjson" }, body: JSON.stringify({ text: sendText, tags: tags.split(/[,;|]/).map((t) => t.trim()).filter(Boolean) }) });
      if (!res.ok) { const body = await res.json().catch(() => ({})); setError(body.message ?? body.error ?? "Could not import"); return; }
      if (!res.body) throw new Error("The server did not return import progress");
      const reader = res.body.getReader(), decoder = new TextDecoder();
      let pending = "", finished = false;
      const handleLine = (line: string) => {
        if (!line.trim()) return;
        const event = JSON.parse(line) as { type: string; processed?: number; total?: number; result?: Result; message?: string };
        if (event.type === "progress") setImportProgress({ processed: event.processed ?? 0, total: event.total ?? 0 });
        if (event.type === "done" && event.result) { setResult(event.result); finished = true; }
        if (event.type === "error") throw new Error(event.message ?? "Could not import");
      };
      while (true) {
        const { done, value } = await reader.read();
        pending += decoder.decode(value, { stream: !done });
        const lines = pending.split("\n"); pending = lines.pop() ?? "";
        for (const line of lines) handleLine(line);
        if (done) { if (pending) handleLine(pending); break; }
      }
      if (!finished) throw new Error("The import ended before a result was returned");
      router.refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not import"); }
    finally { setBusy(false); setImportProgress(null); }
  }

  if (!open) return <div className="flex flex-wrap gap-2">{canExport && <Button size="sm" variant="outline" onClick={() => void exportContacts()} disabled={exporting}>{exporting ? `Exporting… ${Math.ceil(exportBytes / 1024)} KB` : hasExportFilters ? "Export matching contacts" : "Export contacts"}</Button>}<Button size="sm" onClick={() => setOpen(true)}>Import contacts</Button>{exportMessage && <span role="status" className="self-center text-xs text-success">{exportMessage}</span>}{error && <span role="alert" className="self-center text-xs text-danger"><T>{error}</T></span>}</div>;
  return (
    <Card className="mb-6 w-full">
      <CardHeader title="Import contacts" description="Type your contacts in the boxes, or upload a CSV file. Only the phone number is required." action={<div className="flex gap-2">{canExport && <Button size="sm" variant="outline" onClick={() => void exportContacts()} disabled={exporting}>{exporting ? `Exporting… ${Math.ceil(exportBytes / 1024)} KB` : hasExportFilters ? "Export matching CSV" : "Export CSV"}</Button>}<Button size="sm" variant="outline" onClick={() => setOpen(false)}>Close</Button></div>} />
      <CardBody>
        <form onSubmit={submit} className="grid gap-3">
          <div className="rounded-lg border p-3 text-sm">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><strong><T>Your file should have these columns (first row = headings)</T></strong><Button type="button" size="sm" variant="outline" onClick={downloadSample}><T>Download sample CSV</T></Button></div>
            <table className="w-full text-left text-xs">
              <thead><tr className="text-muted-foreground"><th className="py-1 pe-2"><T>Column</T></th><th className="pe-2"><T>Needed?</T></th><th><T>Example</T></th></tr></thead>
              <tbody>
                <tr><td className="py-1 pe-2 font-medium">phone</td><td className="pe-2"><T>Required</T></td><td>9876543210 or +919876543210</td></tr>
                <tr><td className="py-1 pe-2 font-medium">name</td><td className="pe-2"><T>Recommended</T></td><td>Asha Sharma</td></tr>
                <tr><td className="py-1 pe-2 font-medium">email</td><td className="pe-2"><T>Optional</T></td><td>asha@example.com</td></tr>
                <tr><td className="py-1 pe-2 font-medium">tags</td><td className="pe-2"><T>Optional</T></td><td>new-lead;diwali <span className="text-muted-foreground">(separate with ;)</span></td></tr>
              </tbody>
            </table>
          </div>
          <div role="tablist" className="inline-flex w-fit rounded-lg border p-1 text-sm">
            {([["form", "Type contacts"], ["file", "Upload a file"]] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={`rounded-md px-4 py-1.5 ${mode === k ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}><T>{l}</T></button>)}
          </div>
          {mode === "file" ? (
            <FileDrop accept=".csv,.txt,.tsv" ariaLabel="CSV file" label="Click to upload a CSV file or drag it here" hint="CSV, TSV or TXT with a header row" onFile={async (f) => { setText(f ? await f.text() : ""); }} />
          ) : (
            <div className="grid gap-3">
              {people.map((p, i) => (
                <div key={i} className="grid gap-3 rounded-lg border p-3 md:grid-cols-[1fr_1fr_1fr_1fr_auto] md:items-end">
                  <Field label="Name"><Input value={p.name} onChange={(e) => setPerson(i, "name", e.target.value)} placeholder="Asha Sharma" maxLength={80} /></Field>
                  <Field label="Phone *"><Input value={p.phone} onChange={(e) => setPerson(i, "phone", e.target.value)} placeholder="9876543210" inputMode="tel" maxLength={20} aria-invalid={tried && !p.phone.trim() && !!(p.name || p.email || p.tags) ? true : undefined} className={tried && !p.phone.trim() && !!(p.name || p.email || p.tags) ? "border-danger" : ""} /></Field>
                  <Field label="Email"><Input type="email" value={p.email} onChange={(e) => setPerson(i, "email", e.target.value)} placeholder="asha@example.com" maxLength={120} /></Field>
                  <Field label="Tags"><Input value={p.tags} onChange={(e) => setPerson(i, "tags", e.target.value)} placeholder="new-lead, diwali" maxLength={100} /></Field>
                  <Button type="button" size="sm" variant="outline" disabled={people.length === 1} onClick={() => setPeople((r) => r.filter((_, j) => j !== i))} aria-label="Remove this contact">✕</Button>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" size="sm" variant="outline" onClick={() => setPeople((r) => [...r, { name: "", phone: "", email: "", tags: "" }])}>+ <T>Add another contact</T></Button>
                {tried && missingPhone && <span className="text-xs text-danger" role="alert"><T>Every contact needs a phone number.</T></span>}
              </div>
            </div>
          )}
          {preview && (
            <div className="rounded-lg border p-3 text-xs" aria-label="Preview">
              <p className="mb-2 font-medium"><T>Preview</T>: {preview.total} <T>contacts found</T>{preview.hasPhone ? "" : " — "}{!preview.hasPhone && <span className="text-danger"><T>no phone column found, add a heading called phone</T></span>}</p>
              <table className="w-full text-left"><thead><tr className="text-muted-foreground"><th className="pe-2"><T>Name</T></th><th className="pe-2"><T>Phone</T></th><th className="pe-2"><T>Email</T></th><th><T>Tags</T></th></tr></thead>
                <tbody>{preview.rows.map((r, i) => <tr key={i}><td className="pe-2 py-0.5">{r.name || "—"}</td><td className={`pe-2 ${r.phone ? "" : "text-danger"}`}>{r.phone || "missing"}</td><td className="pe-2">{r.email || "—"}</td><td>{r.tags || "—"}</td></tr>)}</tbody></table>
              {preview.total > preview.rows.length && <p className="mt-1 text-muted-foreground">…{preview.total - preview.rows.length} <T>more</T></p>}
            </div>
          )}
          <Field label="Tags for everyone in this list" hint="Optional, added on top of each contact’s own tags. A tag is a label that groups people so a campaign can call them together. Click a suggestion or type your own (small letters, no spaces, comma between).">
            <Input value={tags} onChange={(e) => setTags(e.target.value)} maxLength={200} placeholder="e.g. new-lead, diwali" />
          </Field>
          <div className="flex flex-wrap gap-2" aria-label="Suggested tags">{SUGGESTED_TAGS.map((t) => <button key={t} type="button" onClick={() => addTag(t)} className={`rounded-full border px-3 py-1 text-xs ${tagList.includes(t) ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>{t}</button>)}</div>
          {busy && <div className="grid gap-1" role="status" aria-live="polite"><progress className="w-full" max={Math.max(importProgress?.total ?? 0, 1)} value={importProgress?.processed ?? 0} /><p className="text-xs text-muted-foreground"><T>{importProgress?.total ? `Imported ${importProgress.processed} of ${importProgress.total} contacts…` : "Validating CSV…"}</T></p></div>}
          {error && <p role="alert" className="text-sm text-danger"><T>{error}</T></p>}
          {exportMessage && <p role="status" className="text-sm text-success">{exportMessage}</p>}
          {result && (
            <div className="text-sm" role="status">
              <p><T>Added</T> {result.created}<T>, updated</T> {result.updated}{result.skippedExisting ? `, left ${result.skippedExisting} existing as they were` : ""}{result.duplicatesInFile ? `, ${result.duplicatesInFile} repeated in the file` : ""}.</p>
              {result.problems.length > 0 && <ul className="mt-1 list-disc ps-5 text-muted-foreground">{result.problems.slice(0, 10).map((p) => <li key={p.row}><T>Row</T> {p.row}: {p.reason}</li>)}</ul>}
            </div>
          )}
          <div><Button type="submit" disabled={busy || !sendText.trim()}>{busy ? "Importing…" : "Import"}</Button></div>
        </form>
      </CardBody>
    </Card>
  );
}
