"use client";
import { Camera, Loader2, RefreshCw, Square, Trash2, Upload, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useRequired } from "@/components/ui/required";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { T } from "@/components/t";
import { captureAvatar, type Captured } from "@/lib/avatar-capture";
import { randomScript } from "@/lib/recording-scripts";

export interface SavedAvatar { id: string; name: string; source: string; quality: number; voiceLabel: string | null; createdAt: string }
export interface SavedRecording { id: string; label: string; sizeBytes: number; durationMs: number; script: string | null; createdAt: string }

const MAX_SECONDS = 30;
const stamp = () => new Date().toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const mb = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;

/** Create an avatar from a short video or a photo, record yourself reading a script, keep the recordings, and delete what you no longer need. */
export function AvatarMaker({ avatars, voices, recordings }: { avatars: SavedAvatar[]; voices: Array<{ id: string; label: string }>; recordings: SavedRecording[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"" | "reading" | "saving">("");
  const [progress, setProgress] = useState(0);
  const [cap, setCap] = useState<Captured | null>(null);
  const [name, setName] = useState("");
  const [voice, setVoice] = useState("");
  const [error, setError] = useState("");

  // ---- Webcam recording with a script to read
  const cam = useRef<HTMLVideoElement>(null);
  const media = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const [camOn, setCamOn] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [script, setScript] = useState("");
  const [micOn, setMicOn] = useState(true);
  const [review, setReview] = useState<{ blob: Blob; url: string; script: string; durationMs: number; label: string } | null>(null);
  const [recBusy, setRecBusy] = useState(false);

  useEffect(() => () => { media.current?.getTracks().forEach((t) => t.stop()); clearInterval(timer.current); }, []);
  useEffect(() => () => { if (review) URL.revokeObjectURL(review.url); }, [review]);

  async function openCamera() {
    setError(""); setReview(null);
    try {
      const video = { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" } as const;
      try { media.current = await navigator.mediaDevices.getUserMedia({ video, audio: true }); setMicOn(true); }
      catch (e) {   // no microphone (or it was refused): the face alone is still enough to make an avatar
        if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "NotFoundError" || e.name === "OverconstrainedError")) { media.current = await navigator.mediaDevices.getUserMedia({ video, audio: false }); setMicOn(false); }
        else throw e;
      }
      setScript(randomScript()); setCamOn(true);
      requestAnimationFrame(() => { if (cam.current) { cam.current.srcObject = media.current; void cam.current.play(); } });
    } catch (e) {
      const n = e instanceof DOMException ? e.name : "";
      setError(n === "NotAllowedError" ? "Camera access is blocked. Click the camera icon in the address bar and choose Allow (and check System Settings > Privacy > Camera for Chrome)."
        : n === "NotFoundError" ? "No camera was found on this computer."
        : n === "NotReadableError" ? "The camera is busy in another app (Teams, WhatsApp, Meet). Close it there and try again."
        : `The camera could not be opened${n ? ` (${n})` : ""}.`);
    }
  }
  function closeCamera() { media.current?.getTracks().forEach((t) => t.stop()); media.current = null; clearInterval(timer.current); setCamOn(false); setRecording(false); setSeconds(0); }

  function startRecording() {
    if (!media.current) return;
    const parts: Blob[] = [], t0 = Date.now(), usedScript = script;
    const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
    const r = new MediaRecorder(media.current, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 1_500_000 });
    rec.current = r;
    r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    r.onstop = () => {
      const type = r.mimeType || "video/webm", blob = new Blob(parts, { type });
      closeCamera();
      setReview({ blob, url: URL.createObjectURL(blob), script: usedScript, durationMs: Date.now() - t0, label: `Recording ${stamp()}` });
    };
    r.start(250); setRecording(true); setSeconds(0);
    timer.current = setInterval(() => setSeconds((s) => { if (s + 1 >= MAX_SECONDS && r.state === "recording") r.stop(); return s + 1; }), 1000);
  }

  async function saveRecording() {
    if (!review) return;
    setRecBusy(true); setError("");
    const f = new FormData();
    f.set("video", new File([review.blob], "recording.webm", { type: review.blob.type })); f.set("label", review.label);
    f.set("script", review.script); f.set("durationMs", String(review.durationMs));
    const res = await fetch("/api/avatar-recordings", { method: "POST", body: f });
    setRecBusy(false);
    if (!res.ok) { const j = await res.json().catch(() => ({})) as { message?: string }; setError(j.message ?? "The recording could not be saved."); return; }
    setReview(null); router.refresh();
  }

  async function deleteRecording(id: string) {
    if (!confirm("Delete this recording?")) return;
    const res = await fetch(`/api/avatar-recordings/${id}`, { method: "DELETE" });
    if (res.ok) router.refresh(); else setError("The recording could not be deleted.");
  }

  async function avatarFromRecording(id: string) {
    setError("");
    const blob = await fetch(`/api/avatar-recordings/${id}`).then((r) => (r.ok ? r.blob() : Promise.reject(new Error("The recording could not be loaded."))));
    window.scrollTo({ top: 0, behavior: "smooth" });
    await pick(new File([blob], "recording.webm", { type: blob.type || "video/webm" }));
  }

  // ---- Avatar from footage
  async function pick(file: File | undefined) {
    if (!file) return;
    setError(""); setCap(null); setBusy("reading"); setProgress(0);
    try { const c = await captureAvatar(file, setProgress); setCap(c); if (!name) setName(file.name.replace(/\.[^.]+$/, "").slice(0, 60)); }
    catch (e) { setError(e instanceof Error ? e.message : "The footage could not be read."); }
    finally { setBusy(""); }
  }

  const req = useRequired([["Name", !name.trim()]]);
  async function save() {
    if (!cap) return;
    if (!req.ok()) return;
    setBusy("saving"); setError("");
    const res = await fetch("/api/avatars", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, source: cap.source, image: cap.dataUrl, width: cap.width, height: cap.height, quality: cap.quality, mouth: cap.mouth, voiceProfileId: voice || null, consentGiven: true }),
    });
    setBusy("");
    if (!res.ok) { const j = await res.json().catch(() => ({})) as { message?: string }; setError(j.message ?? "The avatar could not be saved."); return; }
    setCap(null); setName(""); setVoice(""); router.refresh();
  }

  async function remove(id: string) {
    if (!confirm("Delete this avatar?")) return;
    const res = await fetch(`/api/avatars/${id}`, { method: "DELETE" });
    if (res.ok) router.refresh(); else setError("The avatar could not be deleted.");
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader title="Create an avatar" description="Upload a 10 to 30 second video of one person facing the camera (or a clear photo), or record one here. The best frame is chosen for you." />
        <CardBody className="grid gap-4 md:grid-cols-2">
          <div className="grid content-start gap-3">
            {!camOn && !review && (
              <>
                <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-6 text-sm font-medium hover:bg-muted">
                  {busy === "reading" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Upload className="h-4 w-4" aria-hidden />}
                  <T>{busy === "reading" ? `Checking frames… ${Math.round(progress * 100)}%` : "Choose video or photo"}</T>
                  <input type="file" accept="video/*,image/*" className="sr-only" disabled={!!busy} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
                <Button variant="outline" disabled={!!busy} onClick={() => void openCamera()}><Camera className="mr-2 h-4 w-4" aria-hidden /><T>Record with webcam</T></Button>
              </>
            )}

            {camOn && (
              <div className="grid gap-3">
                <div className="relative">
                  <video ref={cam} muted playsInline className="aspect-video w-full -scale-x-100 rounded-xl bg-black object-cover" />
                  {recording && <span className="absolute left-3 top-3 inline-flex items-center gap-2 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white"><span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />{String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")} / 00:{MAX_SECONDS}</span>}
                </div>
                <div className="rounded-xl border border-border bg-muted/40 p-4">
                  <div className="mb-1 flex items-center justify-between text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    <span><T>Read this aloud</T></span>
                    <button type="button" onClick={() => setScript(randomScript(script))} className="inline-flex items-center gap-1 normal-case hover:text-foreground"><RefreshCw className="h-3 w-3" aria-hidden /><T>Next script</T></button>
                  </div>
                  <p className="text-lg leading-snug">{script}</p>
                </div>
                <p className="text-xs text-muted-foreground"><T>Look at the camera and keep your face in the middle. Turn your head a little left and right, then straight again.</T>{!micOn && <> <T>The microphone is off, so only the picture is recorded.</T></>}</p>
                <div className="flex gap-2">
                  {recording
                    ? <Button onClick={() => rec.current?.stop()}><Square className="mr-2 h-4 w-4" aria-hidden /><T>Stop</T></Button>
                    : <Button onClick={startRecording}><Camera className="mr-2 h-4 w-4" aria-hidden /><T>Start recording</T></Button>}
                  {!recording && <Button variant="outline" onClick={closeCamera}><T>Cancel</T></Button>}
                </div>
              </div>
            )}

            {review && (
              <div className="grid gap-3">
                <video src={review.url} controls playsInline className="aspect-video w-full rounded-xl bg-black object-contain" />
                <input value={review.label} onChange={(e) => setReview({ ...review, label: e.target.value })} aria-label="Recording name" maxLength={80} className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm" />
                <p className="text-xs text-muted-foreground">{Math.round(review.durationMs / 1000)} s · {mb(review.blob.size)}</p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={recBusy || !review.label.trim()} onClick={() => void saveRecording()}>{recBusy ? "Saving…" : "Save recording"}</Button>
                  <Button variant="outline" disabled={recBusy} onClick={() => { const r = review; setReview(null); void pick(new File([r.blob], "recording.webm", { type: r.blob.type })); }}><UserRound className="mr-2 h-4 w-4" aria-hidden /><T>Make avatar from it</T></Button>
                  <Button variant="outline" disabled={recBusy} onClick={() => { setReview(null); void openCamera(); }}><T>Record again</T></Button>
                  <Button variant="ghost" disabled={recBusy} onClick={() => setReview(null)}><T>Discard</T></Button>
                </div>
              </div>
            )}

            <ul className="list-disc pl-5 text-xs text-muted-foreground">
              <li><T>One person, face to the camera, good light, mouth closed at some moment.</T></li>
              <li><T>Videos are only read in your browser. Only what you choose to save is stored.</T></li>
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
                {req.note}<Button disabled={busy === "saving"} onClick={() => void save()}>{busy === "saving" ? "Saving…" : "Save avatar"}</Button>
              </>
            ) : <p className="text-sm text-muted-foreground"><T>The chosen frame appears here.</T></p>}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Recordings" description="Your saved webcam recordings. Play them, make an avatar from one, or delete them." />
        <CardBody>
          {recordings.length === 0 ? <p className="text-sm text-muted-foreground"><T>No recordings yet. Record with the webcam above and click Save recording.</T></p> : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {recordings.map((r) => (
                <li key={r.id} className="grid content-start gap-2">
                  <video src={`/api/avatar-recordings/${r.id}`} controls preload="metadata" playsInline className="aspect-video w-full rounded-xl bg-black object-contain" />
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{r.label}</span>
                    <button type="button" aria-label={`Delete ${r.label}`} onClick={() => void deleteRecording(r.id)} className="text-muted-foreground hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
                  </div>
                  <p className="text-xs text-muted-foreground">{new Date(r.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} · {Math.round(r.durationMs / 1000)} s · {mb(r.sizeBytes)}</p>
                  {r.script && <p className="line-clamp-2 text-xs text-muted-foreground">“{r.script}”</p>}
                  <div><Button variant="outline" size="sm" disabled={!!busy} onClick={() => void avatarFromRecording(r.id)}><UserRound className="mr-2 h-4 w-4" aria-hidden /><T>Make avatar from it</T></Button></div>
                </li>
              ))}
            </ul>
          )}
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
