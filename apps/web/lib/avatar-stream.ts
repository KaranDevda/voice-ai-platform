/**
 * Client for the talking-avatar server (scripts/avatar_server.py, MuseTalk on a GPU).
 * The page already plays the AI's voice; this sends the same audio to the server, gets back video of the photo's face speaking it,
 * and draws each frame at exactly the moment its sound is played. To give the server time to draw the first frames, the voice of each
 * answer is started `delay` seconds late (the Live page asks `startDelay()` for that).
 *
 * Frames are small rectangles (the lower face, which is all that moves) drawn over the photo the page already has.
 */

interface Segment { id: number; startPerf: number; durMs: number; env: Float32Array; frames: (ImageBitmap | undefined)[]; count?: number }
interface Open { id: number; startAt: number; endAt: number; ctx: AudioContext; chunks: ArrayBuffer[]; samples: number; rate: number; first: boolean }
export interface AvatarStats { fps: number; renderMs: number; audioMs: number; firstFrameMs: number | null; late: number }

export class AvatarStream {
  /** Seconds the voice of each answer is held back so the first frames are ready in time. */
  delay = 1.3;
  ready = false;
  /** Browser-only mode: no GPU server. The photo is moved in the browser (head motion + a drawn mouth that opens with the voice). */
  local = false;
  mouth = { x: 0.5, y: 0.68, w: 0.16 };   // mouth centre and width as fractions of the photo; the page lets the user nudge them
  private mo = 0;
  onStats?: (s: AvatarStats) => void;
  private ws!: WebSocket;
  private g: CanvasRenderingContext2D;
  private segs = new Map<number, Segment>();
  private cur: Open | null = null;
  private nextId = 1;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private raf = 0;
  private lastEnd = 0;
  private sentAt = new Map<number, number>();
  private lateFrames = 0;
  private showing: "idle" | "video" = "idle";

  private constructor(
    private canvas: HTMLCanvasElement, private idle: ImageBitmap, private fps: number,
    private patch: { x: number; y: number; w: number; h: number }, private size: { w: number; h: number },
  ) {
    canvas.width = size.w; canvas.height = size.h;
    this.g = canvas.getContext("2d")!;
    this.drawIdle();
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Uploads the photo to the avatar server (it finds the face and prepares it), opens the live connection, and returns the ready stream. */
  static async connect(link: string, photo: Blob, canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<AvatarStream> {
    const base = link.trim().replace(/\/$/, "");
    const res = await fetch(`${base}/avatar`, { method: "POST", body: photo, headers: { "content-type": photo.type || "image/jpeg" }, signal });
    if (res.status === 401) throw new Error("The avatar link is wrong or has expired. Paste the AVATAR_URL line from the Colab notebook again.");
    const info = (await res.json().catch(() => ({}))) as { avatar_id?: string; w?: number; h?: number; fps?: number; patch?: { x: number; y: number; w: number; h: number }; error?: string };
    if (!res.ok || !info.avatar_id) throw new Error(info.error ?? `The avatar server could not use this photo (HTTP ${res.status}).`);
    const bitmap = await createImageBitmap(photo, { resizeWidth: info.w!, resizeHeight: info.h!, resizeQuality: "high" });
    const s = new AvatarStream(canvas, bitmap, info.fps ?? 20, info.patch!, { w: info.w!, h: info.h! });
    await s.open(`${base.replace(/^http/, "ws")}/stream/${info.avatar_id}`);
    return s;
  }

  /** No GPU: shows the photo with head motion and a mouth that opens and closes with the AI's voice. Runs entirely in the browser. */
  static async local(photo: Blob, canvas: HTMLCanvasElement): Promise<AvatarStream> {
    const probe = await createImageBitmap(photo);
    const k = Math.min(1, 640 / Math.max(probe.width, probe.height)), w = Math.round(probe.width * k), h = Math.round(probe.height * k);
    probe.close();
    const bitmap = await createImageBitmap(photo, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
    const s = new AvatarStream(canvas, bitmap, 30, { x: 0, y: 0, w: 0, h: 0 }, { w, h });
    s.local = true; s.ready = true;
    s.geo = await findMouth(bitmap, w, h);
    return s;
  }

  private open(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url); ws.binaryType = "arraybuffer"; this.ws = ws;
      ws.onopen = () => { this.ready = true; resolve(); };
      ws.onerror = () => { this.ready = false; reject(new Error("Could not open the live video connection to the avatar server.")); };
      ws.onclose = () => { this.ready = false; };
      ws.onmessage = (m) => this.onMessage(m.data);
    });
  }

  private onMessage(data: ArrayBuffer | string) {
    if (typeof data === "string") {
      const j = JSON.parse(data) as { type: string; seg: number; frames?: number; render_ms?: number; audio_ms?: number };
      const seg = this.segs.get(j.seg);
      if (j.type === "error") { const w = this.waiters.get(j.seg); if (w) { this.waiters.delete(j.seg); w.fail(new Error((j as { message?: string }).message ?? "The GPU could not draw this video.")); } }
      if (j.type === "dropped") { const w = this.waiters.get(j.seg); if (w) { this.waiters.delete(j.seg); w.fail(new Error("The GPU was busy and skipped this clip. Try again.")); } }
      if (j.type === "done" && seg) {
        seg.count = j.frames;
        const w = this.waiters.get(j.seg); if (w) { this.waiters.delete(j.seg); w.ok(); }
        const first = this.firstSeen.get(j.seg) ?? null;
        this.onStats?.({ fps: this.fps, renderMs: j.render_ms ?? 0, audioMs: j.audio_ms ?? 0, firstFrameMs: first, late: this.lateFrames });
      }
      return;
    }
    const dv = new DataView(data); const id = dv.getUint32(0, true), idx = dv.getUint32(4, true);
    const seg = this.segs.get(id);
    if (!seg) return;
    if (!this.firstSeen.has(id)) this.firstSeen.set(id, Math.round(performance.now() - (this.sentAt.get(id) ?? performance.now())));
    const p = createImageBitmap(new Blob([data.slice(8)], { type: "image/jpeg" })).then((bm) => { if (this.segs.has(id)) seg.frames[idx] = bm; else bm.close(); });
    this.decoding.add(p); void p.finally(() => this.decoding.delete(p));
  }
  private firstSeen = new Map<number, number>();

  private waiters = new Map<number, { ok: () => void; fail: (e: Error) => void }>();
  private decoding = new Set<Promise<unknown>>();

  /**
   * For making a video (not a live call): sends the whole voice to the GPU at once and waits until EVERY frame has come back, so playback
   * never has to wait for the GPU and nothing stalls. Call `play()` afterwards with the moment the voice starts.
   */
  async renderWhole(pcm16: ArrayBuffer, rate: number, timeoutMs = 180_000): Promise<number> {
    if (this.local || this.ws.readyState !== 1) throw new Error("The GPU avatar server is not connected.");
    const id = this.nextId++, samples = pcm16.byteLength >> 1, all = new Int16Array(pcm16);
    const win = Math.max(1, Math.round(rate * 0.05)), env = new Float32Array(Math.ceil(samples / win));
    for (let k = 0; k < env.length; k++) { let e = 0; const a = k * win, b = Math.min(samples, a + win); for (let i = a; i < b; i++) e += all[i]! * all[i]!; env[k] = Math.sqrt(e / (b - a)) / 32768; }
    this.segs.set(id, { id, startPerf: Number.POSITIVE_INFINITY, durMs: (samples / rate) * 1000, env, frames: [] });
    const done = new Promise<void>((ok, fail) => {
      this.waiters.set(id, { ok, fail });
      setTimeout(() => fail(new Error("The GPU took too long to draw the video. Try a shorter script.")), timeoutMs);
      this.ws.addEventListener("close", () => fail(new Error("The GPU avatar server disconnected (the Colab tab may have stopped).")), { once: true });
    });
    const bytes = new Uint8Array(8 + pcm16.byteLength); const dv = new DataView(bytes.buffer); dv.setUint32(0, id, true); dv.setUint32(4, rate, true);
    bytes.set(new Uint8Array(pcm16), 8); this.ws.send(bytes);
    await done; await Promise.all([...this.decoding]);
    return id;
  }

  /** Starts showing a clip made by `renderWhole` at AudioContext time `at` (the moment its voice starts). */
  play(id: number, ctx: AudioContext, at: number) { const seg = this.segs.get(id); if (seg) seg.startPerf = this.toPerf(ctx, at); }

  /** How long to hold back the voice at the start of an answer, in seconds (0 when no video is connected). */
  startDelay(): number { return this.ready && !this.local ? this.delay : 0; }

  /** Called for every chunk of the AI's voice, with the moment (AudioContext time) it will start playing. */
  push(pcm16: ArrayBuffer, rate: number, ctx: AudioContext, at: number, durationS: number) {
    if (!this.ready) return;
    // A gap after the last chunk means a new stretch of speech.
    if (this.cur && at > this.cur.endAt + 0.08) this.flush();
    if (!this.cur) this.cur = { id: this.nextId++, startAt: at, endAt: at, ctx, chunks: [], samples: 0, rate, first: at > this.lastEnd + 0.25 };
    this.cur.chunks.push(pcm16); this.cur.samples += pcm16.byteLength >> 1; this.cur.endAt = at + durationS;
    clearTimeout(this.timer);
    // The first stretch of an answer is kept short so frames start early; later ones are longer (less start-up cost per stretch).
    if (this.local) this.timer = setTimeout(() => this.flush(), 20);   // no video to wait for: register the sound's loudness at once
    else if (this.cur.samples / rate >= (this.cur.first ? 0.7 : 1.6)) this.flush();
    else this.timer = setTimeout(() => this.flush(), 160);
  }

  private toPerf(ctx: AudioContext, at: number): number {
    const t = ctx.getOutputTimestamp?.();
    return t && t.contextTime ? (t.performanceTime ?? performance.now()) + (at - t.contextTime) * 1000 : performance.now() + (at - ctx.currentTime) * 1000;
  }

  private flush() {
    clearTimeout(this.timer);
    const c = this.cur; this.cur = null;
    if (!c || !c.samples || (!this.local && this.ws.readyState !== 1)) return;
    const bytes = new Uint8Array(8 + c.samples * 2);
    const dv = new DataView(bytes.buffer); dv.setUint32(0, c.id, true); dv.setUint32(4, c.rate, true);
    let o = 8; for (const b of c.chunks) { bytes.set(new Uint8Array(b), o); o += b.byteLength; }
    const durMs = (c.samples / c.rate) * 1000;
    const all = new Int16Array(bytes.buffer, 8, c.samples);
    const win = Math.max(1, Math.round(c.rate * 0.05)), env = new Float32Array(Math.ceil(c.samples / win));
    for (let k = 0; k < env.length; k++) { let e = 0; const a = k * win, b = Math.min(c.samples, a + win); for (let i = a; i < b; i++) e += all[i]! * all[i]!; env[k] = Math.sqrt(e / (b - a)) / 32768; }
    this.segs.set(c.id, { id: c.id, startPerf: this.toPerf(c.ctx, c.startAt), durMs, env, frames: [] });
    this.lastEnd = c.endAt;
    if (this.local) return;
    this.sentAt.set(c.id, performance.now());
    this.ws.send(bytes);
  }

  /** The caller interrupted the AI: forget everything that was queued. */
  clear() {
    clearTimeout(this.timer); this.cur = null; this.lastEnd = 0;
    for (const s of this.segs.values()) s.frames.forEach((b) => b?.close());
    this.segs.clear(); this.drawIdle();
  }

  private drawIdle() { this.paint(undefined, 0); this.showing = "idle"; }

  // Smoothed speech energy (0..1) and a slow-moving "gesture" phase: they drive head nods and sway so the person is never frozen.
  private energy = 0; private lastT = 0; private nod = 0; private beat = 0;

  /** Draws the photo (and the mouth patch) with natural motion: breathing, slow head sway, and nods that follow the voice. */
  private paint(bm: ImageBitmap | undefined, target: number) {
    const { w, h } = this.size, t = performance.now() / 1000, dt = Math.min(0.1, t - (this.lastT || t)); this.lastT = t;
    this.energy += (target - this.energy) * Math.min(1, dt * 8);
    const talk = Math.min(1, this.energy * 5);
    if (target > 0.12 && this.beat < t - 0.5) { this.beat = t; this.nod = 1; }          // a stressed syllable: a small nod
    this.nod = Math.max(0, this.nod - dt * 3);
    const breathe = Math.sin(t * 1.3) * 0.004;
    const rot = (Math.sin(t * 0.55) * 0.35 + Math.sin(t * 1.7) * 0.15 * talk) * Math.PI / 180;   // head tilt, degrees
    const dx = Math.sin(t * 0.4) * w * 0.003 + Math.sin(t * 1.1) * w * 0.002 * talk;
    const dy = Math.sin(t * 0.7) * h * 0.002 + this.nod * h * 0.006 * talk;
    const sc = 1.04 + breathe + talk * 0.004;                                             // slight zoom hides the edges while moving
    const g = this.g; g.save();
    g.translate(w / 2 + dx, h / 2 + dy); g.rotate(rot); g.scale(sc, sc); g.translate(-w / 2, -h / 2);
    g.drawImage(this.idle, 0, 0, w, h);
    if (bm) g.drawImage(bm, this.patch.x, this.patch.y);
    if (this.local) this.drawMouth(g, target, dt);
    g.restore();
  }

  /** The mouth: the real pixels of the photo are moved. The jaw and lower lip drop with the voice and the opening behind them is drawn dark. */
  private drawMouth(g: CanvasRenderingContext2D, level: number, dt: number) {
    this.mo += (level - this.mo) * Math.min(1, dt * 22);
    const open = Math.min(1, this.mo * 7);
    if (open < 0.04) return;
    const { w: W, h: H } = this.size;
    const m = this.geo ?? { cx: this.mouth.x * W, cy: this.mouth.y * H, w: this.mouth.w * W, chinY: this.mouth.y * H + this.mouth.w * W * 0.9, jawL: this.mouth.x * W - this.mouth.w * W * 1.1, jawR: this.mouth.x * W + this.mouth.w * W * 1.1 };
    const d = m.w * 0.32 * open, L = m.cx - m.w / 2, R = m.cx + m.w / 2;
    // 1. the dark opening between the lips (teeth show a little when it is wide)
    g.save();
    g.beginPath(); g.moveTo(L, m.cy); g.bezierCurveTo(L + m.w * 0.2, m.cy - d * 0.12, R - m.w * 0.2, m.cy - d * 0.12, R, m.cy); g.bezierCurveTo(R - m.w * 0.1, m.cy + d * 1.3, L + m.w * 0.1, m.cy + d * 1.3, L, m.cy); g.closePath();
    const grad = g.createLinearGradient(0, m.cy, 0, m.cy + d * 1.2);
    grad.addColorStop(0, "#1c0709"); grad.addColorStop(0.75, "#3a1216"); grad.addColorStop(1, "#5e2229");
    g.fillStyle = grad; g.fill(); g.clip();
    if (open > 0.3) { g.fillStyle = "rgba(236,230,222,0.9)"; g.fillRect(L + m.w * 0.12, m.cy - 1, m.w * 0.76, d * 0.38); }
    g.restore();
    // 2. the lower lip and chin, moved down by the same amount (the photo's own pixels, softly blended at the edges)
    if (!this.tmp || this.tmp.width !== W || this.tmp.height !== H) { this.tmp = document.createElement("canvas"); this.tmp.width = W; this.tmp.height = H; }
    const t = this.tmp.getContext("2d")!;
    t.globalCompositeOperation = "source-over"; t.clearRect(0, 0, W, H);
    t.drawImage(this.idle, 0, d, W, H);
    const mx = m.cx, my = (m.cy + m.chinY) / 2 + d * 0.6, rx = Math.max(m.w * 0.75, (m.jawR - m.jawL) * 0.4), ry = Math.max(8, (m.chinY - m.cy) * 0.85);
    t.globalCompositeOperation = "destination-in"; t.save(); t.translate(mx, my); t.scale(1, ry / rx);
    const mask = t.createRadialGradient(0, 0, 0, 0, 0, rx); mask.addColorStop(0, "rgba(0,0,0,1)"); mask.addColorStop(0.7, "rgba(0,0,0,1)"); mask.addColorStop(1, "rgba(0,0,0,0)");
    t.fillStyle = mask; t.fillRect(-rx, -rx, rx * 2, rx * 2); t.restore();
    g.save(); g.beginPath(); g.rect(0, m.cy + d, W, H); g.clip(); g.drawImage(this.tmp, 0, 0); g.restore();
  }
  private tmp?: HTMLCanvasElement;
  /** Mouth geometry found on the photo (pixels), or undefined when no face was found. */
  geo?: { cx: number; cy: number; w: number; chinY: number; jawL: number; jawR: number };

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    let active: Segment | undefined;
    for (const s of this.segs.values()) {
      if (now >= s.startPerf && now < s.startPerf + s.durMs + 80) active = s;
      else if (now > s.startPerf + s.durMs + 2500) { s.frames.forEach((b) => b?.close()); this.segs.delete(s.id); this.firstSeen.delete(s.id); this.sentAt.delete(s.id); }
    }
    if (!active) { this.paint(undefined, 0); this.showing = "idle"; return; }
    const want = Math.min(Math.floor(((now - active.startPerf) / 1000) * this.fps), (active.count ?? Infinity) - 1);
    let bm: ImageBitmap | undefined, i = want;
    while (i >= 0 && i > want - 30 && !(bm = active.frames[i])) i--;     // the newest frame that has arrived
    const level = active.env[Math.min(active.env.length - 1, Math.max(0, Math.floor((now - active.startPerf) / 50)))] ?? 0;
    if (this.local) { this.paint(undefined, level); this.showing = "video"; return; }
    if (!bm) { this.lateFrames++; this.paint(undefined, level); return; }   // a late frame must never freeze the picture
    if (i !== want) this.lateFrames++;
    this.paint(bm, level);
    this.showing = "video";
  };

  destroy() {
    cancelAnimationFrame(this.raf); clearTimeout(this.timer); this.ready = false;
    try { this.ws.close(); } catch { /* already closed */ }
    this.clear(); this.idle.close();
  }
}

/** Finds the lips and chin on the photo with MediaPipe Face Landmarker (open source, runs in this browser, files served from /mediapipe). */
async function findMouth(img: ImageBitmap, w: number, h: number): Promise<AvatarStream["geo"]> {
  // MediaPipe reports its "INFO: ..." start-up line through console.error, which Next's dev overlay shows as a crash: hide only those lines.
  const orig = console.error;
  console.error = (...a: unknown[]) => { if (typeof a[0] === "string" && a[0].startsWith("INFO:")) return; orig.apply(console, a); };
  try {
    const mp = await import("@mediapipe/tasks-vision");
    const files = await mp.FilesetResolver.forVisionTasks("/mediapipe/wasm");
    const lm = await mp.FaceLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: "/mediapipe/face_landmarker.task", delegate: "CPU" }, runningMode: "IMAGE", numFaces: 1 });
    const pts = lm.detect(img).faceLandmarks[0]; lm.close();
    if (!pts) return undefined;
    const P = (i: number) => ({ x: pts[i]!.x * w, y: pts[i]!.y * h });
    const a = P(61), b = P(291), up = P(13), lo = P(14), chin = P(152), jl = P(234), jr = P(454);
    return { cx: (a.x + b.x) / 2, cy: (up.y + lo.y) / 2, w: Math.hypot(b.x - a.x, b.y - a.y), chinY: chin.y, jawL: jl.x, jawR: jr.x };
  } catch { return undefined; } finally { console.error = orig; }
}
