"use client";
import { Download, Loader2, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useRequired } from "@/components/ui/required";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { T } from "@/components/t";
import { AvatarStream } from "@/lib/avatar-stream";

export interface VideoAvatar { id: string; name: string; voiceRef: string | null }
export interface VideoVoice { ref: string; label: string }

/** Script to talking video, like HeyGen's editor: the script is spoken in the chosen (cloned) voice and the saved avatar says it; the result is recorded as a video file. */
export function AvatarVideoMaker({ avatars, voices }: { avatars: VideoAvatar[]; voices: VideoVoice[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<AvatarStream | null>(null);
  const [avatarId, setAvatarId] = useState(avatars[0]?.id ?? "");
  const [voice, setVoice] = useState("");
  const [script, setScript] = useState("");
  const [phase, setPhase] = useState<"idle" | "loading" | "voice" | "rendering" | "recording">("idle");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [video, setVideo] = useState<{ url: string; ext: string } | null>(null);
  const avatar = avatars.find((a) => a.id === avatarId);
  const [link, setLink] = useState("");   // the GPU avatar server (same link the Live page uses); empty = browser avatar
  useEffect(() => {
    let own = ""; try { own = localStorage.getItem("voiceai.avatar.link") ?? ""; } catch { /* storage blocked */ }
    if (own) { setLink(own); return; }
    void fetch("/api/avatar-link").then((r) => (r.ok ? r.json() : { link: "" })).then((j: { link: string }) => setLink(j.link)).catch(() => {});
  }, []);
  const gpu = /^https?:\/\//.test(link.trim());

  // The avatar's own linked voice is the default.
  useEffect(() => { setVoice(avatar?.voiceRef && voices.some((v) => v.ref === avatar.voiceRef) ? avatar.voiceRef : voices[0]?.ref ?? ""); }, [avatarId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stream.current?.destroy(); }, []);
  useEffect(() => () => { if (video) URL.revokeObjectURL(video.url); }, [video]);

  const req = useRequired([["Script", !script.trim()], ["Voice", !voice]]);
  async function make() {
    const el = canvas.current;
    if (!el || !avatarId) return;
    if (!req.ok()) return;
    setError(""); setNote(""); setVideo(null); setPhase("loading");
    let ctx: AudioContext | null = null;
    try {
      stream.current?.destroy(); stream.current = null;
      const photo = await fetch(`/api/avatars/${avatarId}`).then((r) => { if (!r.ok) throw new Error("The avatar image could not be loaded."); return r.blob(); });
      // With a GPU link the real lip-sync model (MuseTalk) draws the mouth; without one the browser draws it.
      let useGpu = gpu;
      if (gpu) {   // is the GPU server answering? (Colab stops after a while, and then its link returns a Cloudflare error)
        try { const r = await fetch(`${new URL(link.trim()).origin}/health`, { signal: AbortSignal.timeout(8000) }); useGpu = r.ok; } catch { useGpu = false; }
        if (!useGpu) setNote("The GPU avatar server is not answering (the Colab notebook has stopped, so its link is dead), so the browser avatar was used. For real lip-sync, run the Colab notebook again and paste the new AVATAR_URL link above.");
      }
      const s = useGpu ? await AvatarStream.connect(link, photo, el) : await AvatarStream.local(photo, el); stream.current = s;
      setPhase("voice");
      // Hindi (Devanagari) in a cloned voice always goes to IndicF5, which clones the voice in Hindi far more closely than the built-in engines.
      let res: Response | null = null;
      if (/[\u0900-\u097F]/.test(script) && voice.startsWith("profile:")) {
        const r = await fetch("/api/avatar-tts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: script.trim(), voice }) }).catch(() => null);
        if (r?.ok) { res = r; setNote((n) => `${n ? n + " " : ""}Hindi voice made with IndicF5.`.trim()); }
        else {
          const j = r ? await r.json().catch(() => ({})) as { message?: string } : {};
          setNote((n) => `${n ? n + " " : ""}IndicF5 could not be used (${j.message ?? "it is not reachable"}), so the normal voice engine was used.`.trim());
        }
      }
      res ??= await fetch("/api/studio/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: script.trim(), voice }) });
      if (!res.ok) { const j = await res.json().catch(() => ({})) as { message?: string; error?: string }; throw new Error(j.message ?? j.error ?? `The voice could not be made (HTTP ${res.status}).`); }
      ctx = new AudioContext();
      const decoded = await ctx.decodeAudioData(await res.arrayBuffer());
      // Record the picture and the sound together.
      const dest = ctx.createMediaStreamDestination();
      const src = ctx.createBufferSource(); src.buffer = decoded; src.connect(dest); src.connect(ctx.destination);
      const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
      const rec = new MediaRecorder(new MediaStream([...el.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]), mime ? { mimeType: mime } : undefined);
      const parts: Blob[] = []; rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      const done = new Promise<void>((r) => { rec.onstop = () => r(); });
      const mono = decoded.getChannelData(0), rate = decoded.sampleRate;
      let at = ctx.currentTime + 0.4;
      if (useGpu) {
        // Draw every frame on the GPU first (nothing is shown yet), then play voice and picture together: no waiting, no stops.
        setPhase("rendering");
        const pcm = new Int16Array(mono.length);
        for (let k = 0; k < mono.length; k++) pcm[k] = Math.max(-1, Math.min(1, mono[k]!)) * 32767;
        const clip = await s.renderWhole(pcm.buffer, rate);
        at = ctx.currentTime + 0.4; s.play(clip, ctx, at);
      } else {
        // Browser avatar: give the mouth the loudness of each 200 ms of the voice, at the moment that part plays.
        const step = Math.round(rate * 0.2);
        for (let i = 0; i < mono.length; i += step) {
          const part = mono.subarray(i, Math.min(mono.length, i + step)), pcm = new Int16Array(part.length);
          for (let k = 0; k < part.length; k++) pcm[k] = Math.max(-1, Math.min(1, part[k]!)) * 32767;
          s.push(pcm.buffer, rate, ctx, at + i / rate, part.length / rate);
        }
      }
      setPhase("recording"); rec.start(100); src.start(at);
      await new Promise<void>((r) => { src.onended = () => r(); });
      await new Promise((r) => setTimeout(r, 400)); rec.stop(); await done;
      const type = rec.mimeType || "video/webm";
      setVideo({ url: URL.createObjectURL(new Blob(parts, { type })), ext: type.includes("mp4") ? "mp4" : "webm" });
    } catch (e) { setError(e instanceof Error ? e.message : "The video could not be made."); }
    finally { setPhase("idle"); void ctx?.close(); }
  }

  const busy = phase !== "idle";
  if (avatars.length === 0) return null;
  return (
    <Card>
      <CardHeader title="Make a video" description="Type a script. The avatar says it in the chosen voice and you download the video." />
      <CardBody className="grid gap-4 md:grid-cols-2">
        <div className="grid content-start gap-3">
          <select value={avatarId} onChange={(e) => setAvatarId(e.target.value)} disabled={busy} aria-label="Avatar" className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm">
            {avatars.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select value={voice} onChange={(e) => setVoice(e.target.value)} disabled={busy} aria-label="Voice" className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm">
            {voices.map((v) => <option key={v.ref} value={v.ref}>{v.label}{v.ref === avatar?.voiceRef ? " (avatar's voice)" : ""}</option>)}
          </select>
          <input value={link} onChange={(e) => { setLink(e.target.value); try { localStorage.setItem("voiceai.avatar.link", e.target.value); } catch { /* storage blocked */ } }} disabled={busy}
            placeholder="GPU avatar link for real lip-sync (optional)" aria-label="GPU avatar link" spellCheck={false} className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm" />
          <p className="-mt-1 text-xs text-muted-foreground"><T>{gpu ? "Real lip-sync from the GPU avatar server (MuseTalk)." : "Browser avatar (head motion and a drawn mouth). Paste the AVATAR_URL link from the avatar notebook for real lip-sync."}</T></p>
          <textarea value={script} onChange={(e) => setScript(e.target.value)} disabled={busy} rows={6} maxLength={2000} placeholder="Type what the avatar should say…" aria-label="Script" className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm" />
          {req.note}<Button disabled={busy} onClick={() => void make()}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <Play className="mr-2 h-4 w-4" aria-hidden />}
            <T>{phase === "loading" ? "Preparing the face…" : phase === "voice" ? "Making the voice…" : phase === "rendering" ? "Drawing the lip-sync on the GPU…" : phase === "recording" ? "Recording…" : "Make video"}</T>
          </Button>
          {note && <p className="text-sm text-amber-600">{note}</p>}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        </div>
        <div className="grid content-start gap-3">
          <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-muted">
            <canvas ref={canvas} className={`absolute inset-0 h-full w-full object-cover ${phase === "idle" && !video ? "invisible" : ""}`} />
            {phase === "idle" && video && <video src={video.url} controls className="absolute inset-0 h-full w-full bg-black object-contain" />}
          </div>
          {video && <a href={video.url} download={`${avatar?.name ?? "avatar"}.${video.ext}`} className="inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted"><Download className="h-4 w-4" aria-hidden /><T>Download video</T></a>}
        </div>
      </CardBody>
    </Card>
  );
}
