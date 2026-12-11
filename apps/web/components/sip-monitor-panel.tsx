"use client";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardBody, CardHeader } from "./ui/card";
import { Field, Input } from "./ui/form";
import { useRequired } from "./ui/required";
import { T, useT, useLang } from "./t";
import { formatDateTime } from "@/lib/utils";

type Status = "ok" | "degraded" | "down";
interface Check { name: string; status: string; detail: string }
interface Monitor { id: string; name: string; originationUrls: string[]; lastHealthStatus: Status | null; lastHealthJson: { checks: Check[] } | null; lastCheckedAt: string | null }
const TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = { ok: "success", degraded: "warning", down: "danger" };
const LABEL: Record<string, string> = { ok: "Healthy", degraded: "Degraded", down: "Down" };

/** Watches SIP addresses with no carrier account: the worker tests each every few minutes and e-mails the admins when one stops answering. */
export function SipMonitorPanel({ canManage, monitors }: { canManage: boolean; monitors: Monitor[] }) {
  const lang = useLang();
  const router = useRouter();
  const t = useT();
  const [name, setName] = useState("");
  const [sipUrl, setSipUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function call(key: string, url: string, init: RequestInit, after?: () => void) {
    setBusy(key); setError("");
    try {
      const res = await fetch(url, { ...init, headers: { "content-type": "application/json" } });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) { setError(b.message ?? b.hint ?? b.error ?? "Request failed"); return; }
      after?.(); router.refresh();
    } catch { setError("Could not reach the server. Try again."); }
    finally { setBusy(""); }
  }
  const req = useRequired([["Name", !name.trim()], ["SIP address", !sipUrl.trim()]]);
  function add(e: FormEvent) {
    e.preventDefault();
    if (!req.ok()) return;
    void call("add", "/api/trunks/monitor", { method: "POST", body: JSON.stringify({ name, sipUrl }) }, () => { setName(""); setSipUrl(""); });
  }

  return (
    <Card>
      <CardHeader title={t("SIP address monitor")} description={t("Watch your own SIP address. It is tested every few minutes, and your admins get an e-mail when it stops answering and when it is back. No carrier account is needed.")} />
      <CardBody className="grid gap-4">
        {monitors.length === 0 && <p className="text-sm text-muted-foreground"><T>No SIP address is being watched yet.</T></p>}
        {monitors.map((m) => (
          <div key={m.id} className="grid gap-2 rounded-md border border-border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{m.name}</span>
              {m.lastHealthStatus ? <Badge tone={TONE[m.lastHealthStatus] ?? "neutral"}>{t(LABEL[m.lastHealthStatus] ?? m.lastHealthStatus)}</Badge> : <Badge tone="neutral">{t("Not checked yet")}</Badge>}
              {m.lastCheckedAt && <span className="text-xs text-muted-foreground">{formatDateTime(m.lastCheckedAt, lang)}</span>}
              <span className="ms-auto flex gap-2">
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void call(`h${m.id}`, `/api/trunks/${m.id}/health`, { method: "POST" })}>{busy === `h${m.id}` ? t("Checking…") : t("Check health")}</Button>
                {canManage && <Button size="sm" variant="outline" disabled={!!busy} onClick={() => { if (confirm(t("Stop watching this SIP address?"))) void call(`d${m.id}`, `/api/trunks/${m.id}`, { method: "DELETE" }); }}>{t("Delete")}</Button>}
              </span>
            </div>
            <div className="text-xs text-muted-foreground"><T>Your SIP address:</T> <span className="font-mono">{m.originationUrls.join(", ") || "—"}</span></div>
            {m.lastHealthJson && <ul className="grid gap-1">{m.lastHealthJson.checks.map((c) => <li key={c.name} className="flex gap-2 text-xs"><Badge tone={TONE[c.status] ?? "neutral"}>{c.name}</Badge><span>{c.detail}</span></li>)}</ul>}
          </div>
        ))}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {canManage && (
          <form onSubmit={add} className="grid gap-3 sm:grid-cols-2">
            <Field label={t("Name")}><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></Field>
            <Field label={t("Your SIP address")} hint="sip:pbx.example.com or sips:sbc.example.com:5061"><Input value={sipUrl} onChange={(e) => setSipUrl(e.target.value)} maxLength={255} required /></Field>
            {req.note}<div><Button type="submit" disabled={!!busy}>{busy === "add" ? t("Adding…") : t("Start watching")}</Button></div>
          </form>
        )}
      </CardBody>
    </Card>
  );
}
