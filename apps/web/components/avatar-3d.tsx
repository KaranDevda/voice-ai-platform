"use client";
import { ImagePlus, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AvatarStream, type AvatarStats } from "@/lib/avatar-stream";
import { T } from "./t";

const K = { link: "voiceai.avatar.link", photo: "voiceai.avatar.photo", delay: "voiceai.avatar.delay", mode: "voiceai.avatar.mode", mouth: "voiceai.avatar.mouth" };
const read = (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private window or storage full */ } };

/**
 * A real person's face from one photo, speaking the AI's voice as live video (MuseTalk on a GPU, streamed back frame by frame).
 * The photo is sent to your own avatar server (the Colab notebook) and nowhere else.
 */
export function AvatarVideo({ onStream, onVoice }: { onStream: (s: AvatarStream | null) => void; /** Called with the voice linked to a saved avatar (a voice profile id) when one is chosen. */ onVoice?: (voiceProfileId: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<AvatarStream | null>(null);
  const [link, setLink] = useState("");
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [preview, setPreview] = useState("");
  const [delay, setDelay] = useState(1.3);
  const [status, setStatus] = useState<"setup" | "connecting" | "ready" | "error">("setup");
  const [message, setMessage] = useState("");
  const [stats, setStats] = useState<AvatarStats | null>(null);
  const [tries, setTries] = useState(0);
  const [found, setFound] = useState(false);   // the face's mouth was located automatically
  const [local, setLocal] = useState(true);   // true: browser-only avatar (no GPU); false: the GPU avatar server
  const [mouth, setMouth] = useState({ x: 0.5, y: 0.68, w: 0.16 });
  const [saved, setSaved] = useState<Array<{ id: string; name: string; voiceProfileId?: string | null }>>([]);   // avatars made on the Avatars page

  useEffect(() => { void fetch("/api/avatars").then((r) => (r.ok ? r.json() : [])).then((l: Array<{ id: string; name: string; voiceProfileId?: string | null }>) => setSaved(l)).catch(() => {}); }, []);
  async function useSaved(id: string) {
    if (!id) return;
    const v = saved.find((a) => a.id === id)?.voiceProfileId; if (v) onVoice?.(v);
    const blob = await fetch(`/api/avatars/${id}`).then((r) => r.blob());
    const url = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(blob); });
    write(K.photo, url); setPreview(url); setPhoto(blob);
  }

  useEffect(() => {
    setLink(read(K.link));
    if (!read(K.link)) void fetch("/api/avatar-link").then((r) => (r.ok ? r.json() : { link: "" })).then((j: { link: string }) => { if (j.link) { setLink(j.link); setLocal(false); } }).catch(() => {});
    if (read(K.mode) === "gpu") setLocal(false);
    try { const m = JSON.parse(read(K.mouth) || "null"); if (m && typeof m.x === "number") setMouth(m); } catch { /* keep the default */ }
    const d = Number(read(K.delay)); if (d >= 0.6 && d <= 3) setDelay(d);
    const p = read(K.photo);
    if (p.startsWith("data:")) void fetch(p).then((r) => r.blob()).then((b) => { setPhoto(b); setPreview(p); });
  }, []);
  useEffect(() => { if (stream.current) stream.current.mouth = mouth; write(K.mouth, JSON.stringify(mouth)); }, [mouth]);
  useEffect(() => { if (stream.current) stream.current.delay = delay; write(K.delay, String(delay)); }, [delay]);

  // Connect (or reconnect) whenever there is both a link and a photo.
  useEffect(() => {
    const el = canvas.current;
    if (!el || !photo || (!local && !/^https?:\/\//.test(link.trim()))) { setStatus("setup"); return; }
    const ctl = new AbortController(); let dead = false;
    setStatus("connecting"); setMessage(""); setStats(null);
    (local ? AvatarStream.local(photo, el) : AvatarStream.connect(link, photo, el, ctl.signal)).then((s) => {
      if (dead) { s.destroy(); return; }
      s.delay = delay; s.mouth = mouth; setFound(!!s.geo); s.onStats = setStats; stream.current = s; onStream(s); setStatus("ready");
    }).catch((e) => { if (!dead) { setStatus("error"); setMessage(e instanceof Error ? e.message : "The avatar could not start."); } });
    return () => { dead = true; ctl.abort(); stream.current?.destroy(); stream.current = null; onStream(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, photo, tries, local]);

  function choose(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setStatus("error"); setMessage("Choose a photo (JPG or PNG)."); return; }
    const r = new FileReader();
    r.onload = () => { const url = String(r.result); if (url.length < 3_000_000) write(K.photo, url); setPreview(url); setPhoto(file); };
    r.readAsDataURL(file);
  }

  const shown = status === "ready";
  return (
    <div className="grid gap-3">
      <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-muted">
        {preview && !shown && /* eslint-disable-next-line @next/next/no-img-element */ <img src={preview} alt="" className="absolute inset-0 h-full w-full object-cover" />}
        <canvas ref={canvas} className={`absolute inset-0 h-full w-full object-cover ${shown ? "" : "invisible"}`} aria-label="Live talking avatar" />
        {status !== "ready" && (
          <div className="absolute inset-0 grid place-items-center bg-background/55 p-4 text-center text-sm">
            {status === "connecting" ? <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /><T>{local ? "Preparing the photo…" : "Preparing the face on the GPU…"}</T></span>
              : <T>{status === "error" ? message : !local && !link.trim() ? "Paste the avatar link from the Colab notebook, then choose a photo." : "Choose a clear, front-facing photo of a face."}</T>}
          </div>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={local} onChange={(e) => { setLocal(e.target.checked); write(K.mode, e.target.checked ? "browser" : "gpu"); }} />
        <T>Browser avatar (no GPU: head motion and mouth follow the voice)</T>
      </label>
      {local && !found && status === "ready" && (
        <div className="grid gap-1 text-xs text-muted-foreground">
          <span><T>No face was found automatically. Move the mouth onto the photo&apos;s mouth:</T></span>
          <label className="flex items-center gap-2"><span className="w-16"><T>Left / right</T></span><input className="flex-1" type="range" min={0.2} max={0.8} step={0.005} value={mouth.x} onChange={(e) => setMouth({ ...mouth, x: Number(e.target.value) })} /></label>
          <label className="flex items-center gap-2"><span className="w-16"><T>Up / down</T></span><input className="flex-1" type="range" min={0.4} max={0.95} step={0.005} value={mouth.y} onChange={(e) => setMouth({ ...mouth, y: Number(e.target.value) })} /></label>
          <label className="flex items-center gap-2"><span className="w-16"><T>Size</T></span><input className="flex-1" type="range" min={0.06} max={0.32} step={0.005} value={mouth.w} onChange={(e) => setMouth({ ...mouth, w: Number(e.target.value) })} /></label>
        </div>
      )}
      <input hidden={local} value={link} onChange={(e) => { setLink(e.target.value); write(K.link, e.target.value); }} placeholder="Avatar link (https://….trycloudflare.com/…)"
        className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm" aria-label="Avatar link" spellCheck={false} />
      {saved.length > 0 && (
        <select defaultValue="" onChange={(e) => void useSaved(e.target.value)} aria-label="Saved avatars" className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm">
          <option value="">Use a saved avatar…</option>
          {saved.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      )}
      <div className="flex gap-2">
        <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted">
          <ImagePlus className="h-4 w-4" aria-hidden /><T>{photo ? "Change photo" : "Choose photo"}</T>
          <input type="file" accept="image/*" className="sr-only" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {status === "error" && <button type="button" onClick={() => setTries((n) => n + 1)} className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"><T>Retry</T></button>}
      </div>
      <label className={`grid gap-1 text-xs text-muted-foreground ${local ? "hidden" : ""}`}>
        <span><T>Lip-sync delay</T>: {delay.toFixed(1)} s <T>(lower is faster; raise it if the mouth is late)</T></span>
        <input type="range" min={0.6} max={3} step={0.1} value={delay} onChange={(e) => setDelay(Number(e.target.value))} />
      </label>
      {stats && <p className="text-xs text-muted-foreground">{stats.audioMs} ms of speech drawn in {stats.renderMs} ms{stats.firstFrameMs !== null ? ` · first frame after ${stats.firstFrameMs} ms` : ""}{stats.late ? ` · ${stats.late} late frames` : ""}</p>}
      <p className="text-xs text-muted-foreground"><T>{local ? "The photo stays in this browser." : "The photo is sent only to your avatar server."}</T></p>
    </div>
  );
}
