"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardBody, CardHeader } from "./ui/card";
import { T } from "./t";

interface Props {
  canEdit: boolean;
  configured: boolean;
  status: { connected: boolean; email: string | null; status: "ok" | "needs_reconnect" | "error" | null; lastError: string | null };
  notice: string | null;
}
const NOTICE: Record<string, string> = {
  connected: "Google Calendar is connected.",
  denied: "Google Calendar was not connected: you did not allow access.",
  bad_state: "That sign-in link was not valid or had expired. Please try again.",
  failed: "Google did not accept the connection. Please try again.",
  not_configured: "This server has no Google sign-in set up yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET).",
  forbidden: "Only an admin can connect the calendar.",
};

/** Connect or disconnect Google Calendar; shows whether bookings can be added to it. */
export function CalendarCard({ canEdit, configured, status, notice }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function disconnect() {
    if (!confirm("Disconnect Google Calendar? Events already created stay in the calendar.")) return;
    setBusy(true); setError("");
    const res = await fetch("/api/calendar/disconnect", { method: "POST" });
    setBusy(false);
    if (res.ok) router.replace("/settings"); else setError("Could not disconnect. You may not have permission.");
    router.refresh();
  }
  const bad = status.status === "needs_reconnect" || status.status === "error";
  return (
    <Card className="mb-6">
      <CardHeader title="Google Calendar" description="Bookings made on calls are checked against your calendar and added to it" />
      <CardBody className="grid gap-3">
        {notice && NOTICE[notice] && <p className={`text-sm ${notice === "connected" ? "text-emerald-600" : "text-destructive"}`} role="status"><T>{NOTICE[notice]}</T></p>}
        {status.connected ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Badge tone={bad ? "danger" : "success"}>{bad ? "Needs attention" : "Connected"}</Badge>
            {status.email && <span>{status.email}</span>}
            {canEdit && <Button type="button" variant="outline" onClick={disconnect} disabled={busy}><T>Disconnect</T></Button>}
            {canEdit && bad && configured && <a href="/api/calendar/connect" className="text-sm underline"><T>Reconnect</T></a>}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Badge tone="neutral">Not connected</Badge>
            {canEdit && (configured
              ? <a href="/api/calendar/connect" className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"><T>Connect Google Calendar</T></a>
              : <span className="text-muted-foreground"><T>Ask your administrator to add the Google sign-in keys to the server first.</T></span>)}
          </div>
        )}
        {bad && status.lastError && <p className="text-xs text-destructive">{status.lastError}</p>}
        {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
        <p className="text-xs text-muted-foreground"><T>When a caller asks for a time that is already busy or outside working hours, the AI offers the next free times. Confirmed callbacks appear as events, and cancelled or changed bookings are removed. If Google is unreachable, the booking is still saved.</T></p>
      </CardBody>
    </Card>
  );
}
