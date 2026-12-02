"use client";
import { Camera, Loader2, Square, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { T } from "@/components/t";
import { captureAvatar, type Captured } from "@/lib/avatar-capture";

export interface SavedAvatar { id: string; name: string; source: string; quality: number; voiceLabel: string | null; createdAt: string }

/** Create an avatar from a short video or a photo: the best frame is picked in the browser, then saved with consent and an optional cloned voice. */
export function AvatarMaker({ avatars, voices }: { avatars: SavedAvatar[]; voices: Array<{ id: string; label: string }> }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"" | "reading" | "saving">("");
  const [progress, setProgress] = useState(0);
  const [cap, setCap] = useState<Captured | null>(null);
  const [name, setName] = useState("");
  const [voice, setVoice] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");

  // Webcam recording: the person records themselves for a few seconds, and the clip goes through the same best-frame picker as an upload.
  const cam = useRef<HTMLVideoElement>(null);
  const media = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const [camOn, setCamOn] = useState(false);
  const [recording, setRecording] = useState(false);
  useEffect(() => () => media.current?.getTracks().forEach((t) => t.stop()), []);
  async function openCamera() {
    setError("");
    try {
      media.current = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720, facingMode: "user" }, audio: false });
      setCamOn(true);
      requestAnimationFrame(() => { if (cam.current) { cam.current.srcObject = media.current; void cam.current.play(); } });
    } catch (e) {
      const n = e instanceof DOMException ? e.name : "";
      setError(n === "NotAllowedError" ? "Camera access is blocked. Click the camera icon in the address bar and choose Allow (and check System Settings > Privacy > Camera for Chrome)."
        : n === "NotFoundError" ? "No camera was found on this computer."
        : n === "NotReadableError" ? "The camera is busy in another app (Teams, WhatsApp, Meet). Close it there and try again."
        : `The camera could not be opened${n ? ` (${n})` : ""}.`);
    }
  }
  function closeCamera() { media.current?.getTracks().forEach((t) => t.stop()); media.current = null; setCamOn(false); setRecording(false); }
  function startRecording() {
    if (!media.current) return;
    const parts: Blob[] = [];
    const r = new MediaRecorder(media.current); rec.current = r;
    r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    r.onstop = () => { const type = r.mimeType || "video/webm"; closeCamera(); void pick(new File([new Blob(parts, { type })], "webcam.webm", { type })); };
    r.start(); setRecording(true);
    setTimeout(() => { if (r.state === "recording") r.stop(); }, 12000);   // 12 seconds is plenty
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(""); setCap(null); setBusy("reading"); setProgress(0);
    try { const c = await captureAvatar(file, setProgress); setCap(c); if (!name) setName(file.name.replace(/\.[^.]+$/, "").slice(0, 60)); }
    catch (e) { setError(e instanceof Error ? e.message : "The footage could not be read."); }
    finally { setBusy(""); }
  }

  async function save() {
    if (!cap) return;
    setBusy("saving"); setError("");
    const res = await fetch("/api/avatars", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, source: cap.source, image: cap.dataUrl, width: cap.width, height: cap.height, quality: cap.quality, mouth: cap.mouth, voiceProfileId: voice || null, consentGiven: consent }),
    });
    setBusy("");
    if (!res.ok) { const j = await res.json().catch(() => ({})) as { message?: string }; setError(j.message ?? "The avatar could not be saved."); return; }
    setCap(null); setName(""); setVoice(""); setConsent(false); router.refresh();
  }

  async function remove(id: string) {
    if (!confirm("Delete this avatar?")) return;
    const res = await fetch(`/api/avatars/${id}`, { method: "DELETE" });
    if (res.ok) router.refresh(); else setError("The avatar could not be deleted.");
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader title="Create an avatar" description="Upload a 10 to 30 second video of one person facing the camera (or a clear photo). The best frame is chosen for you." />
        <CardBody className="grid gap-4 md:grid-cols-2">
          <div className="grid content-start gap-3">
            <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-6 text-sm font-medium hover:bg-muted">
              {busy === "reading" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Upload className="h-4 w-4" aria-hidden />}
              <T>{busy === "reading" ? `Checking frames… ${Math.round(progress * 100)}%` : "Choose video or photo"}</T>
              <input type="file" accept="video/*,image/*" className="sr-only" disabled={!!busy} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            {camOn ? (
              <div className="grid gap-2">
                <video ref={cam} muted playsInline className="aspect-video w-full -scale-x-100 rounded-xl bg-black object-cover" />
                <p className="text-xs text-muted-foreground"><T>Look at the camera, keep your face in the middle, and turn your head slowly left and right, then straight again. Recording stops by itself after 12 seconds.</T></p>
                <div className="flex gap-2">
                  {recording
                    ? <Button onClick={() => rec.current?.stop()}><Square className="mr-2 h-4 w-4" aria-hidden /><T>Stop</T></Button>
                    : <Button onClick={startRecording}><Camera className="mr-2 h-4 w-4" aria-hidden /><T>Start recording</T></Button>}
                  {!recording && <Button variant="outline" onClick={closeCamera}><T>Cancel</T></Button>}
                </div>
              </div>
            ) : <Button variant="outline" disabled={!!busy} onClick={() => void openCamera()}><Camera className="mr-2 h-4 w-4" aria-hidden /><T>Record with webcam</T></Button>}
            <ul className="list-disc pl-5 text-xs text-muted-foreground">
              <li><T>One person, face to the camera, good light, mouth closed at some moment.</T></li>
              <li><T>The video never leaves your browser; only the chosen frame is saved.</T></li>
            </ul>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          </div>
          <div className="grid content-start gap-3">
            {cap ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={cap.dataUrl} alt="Chosen avatar frame" className="aspect-square w-full rounded-xl bg-muted object-cover" />
                <p className="text-xs text-muted-foreground">
                  <T>Best of</T> {cap.framesChecked} <T>frames</T> · <T>quality</T> {Math.round(cap.quality * 100)}%{cap.notes.length ? ` · ${cap.notes.join(", ")}` : ""}
                </p>
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Avatar name" aria-label="Avatar name" maxLength={80} className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm" />
                <select value={voice} onChange={(e) => setVoice(e.target.value)} aria-label="Voice" className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm">
                  <option value="">No voice linked</option>
                  {voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                  <span><T>The person in this footage agreed to have an avatar made of them and used in calls.</T></span>
                </label>
                <Button disabled={!consent || !name.trim() || busy === "saving"} onClick={() => void save()}>{busy === "saving" ? "Saving…" : "Save avatar"}</Button>
              </>
            ) : <p className="text-sm text-muted-foreground"><T>The chosen frame appears here.</T></p>}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Your avatars" description="Use one on the Live conversation page." />
        <CardBody>
          {avatars.length === 0 ? <p className="text-sm text-muted-foreground"><T>No avatars yet.</T></p> : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {avatars.map((a) => (
                <li key={a.id} className="grid gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/avatars/${a.id}`} alt={a.name} className="aspect-square w-full rounded-xl bg-muted object-cover" />
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{a.name}</span>
                    <button type="button" aria-label={`Delete ${a.name}`} onClick={() => void remove(a.id)} className="text-muted-foreground hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
                  </div>
                  <div className="flex flex-wrap gap-1"><Badge>{a.source}</Badge>{a.voiceLabel && <Badge>{a.voiceLabel}</Badge>}</div>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
