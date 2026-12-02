/**
 * Makes an avatar from footage, the way "instant avatar" tools do: take a short video (or one photo), look at many frames,
 * score each for how good an avatar it makes, and keep the best one. Runs entirely in the browser (MediaPipe face landmarks);
 * only the chosen frame is sent on to be saved.
 *
 * A good avatar frame: one face, looking at the camera, upright, mouth closed, sharp, centred, and big enough in the picture.
 */

export interface Mouth { cx: number; cy: number; w: number; chinY: number; jawL: number; jawR: number }
export interface FrameScore { score: number; mouth?: Mouth; notes: string[] }
export interface Captured { dataUrl: string; width: number; height: number; quality: number; mouth: Mouth | null; framesChecked: number; notes: string[]; source: "video" | "photo" }

const MAX_SIDE = 640;
const SAMPLES = 24;

type Landmarker = { detect(img: CanvasImageSource): { faceLandmarks: Array<Array<{ x: number; y: number }>> }; close(): void };

async function makeLandmarker(): Promise<Landmarker> {
  const orig = console.error;   // MediaPipe prints an "INFO:" start-up line through console.error, which Next's dev overlay shows as a crash
  console.error = (...a: unknown[]) => { if (typeof a[0] === "string" && a[0].startsWith("INFO:")) return; orig.apply(console, a); };
  try {
    const mp = await import("@mediapipe/tasks-vision");
    const files = await mp.FilesetResolver.forVisionTasks("/mediapipe/wasm");
    return (await mp.FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: "/mediapipe/face_landmarker.task", delegate: "CPU" }, runningMode: "IMAGE", numFaces: 2,
    })) as unknown as Landmarker;
  } finally { console.error = orig; }
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** Sharpness: variance of a Laplacian on a small grey copy. Blurry frames (motion, focus) score low. */
function sharpness(c: HTMLCanvasElement): number {
  const w = 160, h = Math.max(1, Math.round((160 * c.height) / c.width));
  const t = document.createElement("canvas"); t.width = w; t.height = h;
  const g = t.getContext("2d", { willReadFrequently: true })!; g.drawImage(c, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, grey = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) grey[i] = d[i * 4]! * 0.299 + d[i * 4 + 1]! * 0.587 + d[i * 4 + 2]! * 0.114;
  let sum = 0, sq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, l = 4 * grey[i]! - grey[i - 1]! - grey[i + 1]! - grey[i - w]! - grey[i + w]!;
    sum += l; sq += l * l; n++;
  }
  const v = sq / n - (sum / n) ** 2;
  return clamp01(v / 400);
}

export function scoreFrame(lm: Landmarker, c: HTMLCanvasElement): FrameScore {
  const notes: string[] = [];
  const faces = lm.detect(c).faceLandmarks;
  if (faces.length === 0) return { score: 0, notes: ["no face"] };
  if (faces.length > 1) return { score: 0, notes: ["more than one face"] };
  const f = faces[0]!, W = c.width, H = c.height;
  const P = (i: number) => ({ x: f[i]!.x * W, y: f[i]!.y * H });
  const nose = P(1), jl = P(234), jr = P(454), eyeL = P(33), eyeR = P(263), up = P(13), lo = P(14), mA = P(61), mB = P(291), chin = P(152), top = P(10);
  const faceW = Math.hypot(jr.x - jl.x, jr.y - jl.y), faceH = Math.hypot(chin.x - top.x, chin.y - top.y);
  // Facing the camera: the nose sits halfway between the cheeks (turned heads push it to one side).
  const yaw = Math.abs((nose.x - (jl.x + jr.x) / 2) / faceW);
  const front = clamp01(1 - yaw / 0.12);
  // Upright: the line through the eyes is level.
  const tilt = Math.abs(Math.atan2(eyeR.y - eyeL.y, eyeR.x - eyeL.x)) * (180 / Math.PI);
  const upright = clamp01(1 - tilt / 12);
  // Looking straight, not up or down: the nose is a little below the eye line, about 40% of the face height.
  const pitchR = (nose.y - (eyeL.y + eyeR.y) / 2) / faceH, level = clamp01(1 - Math.abs(pitchR - 0.2) / 0.15);
  // Size and place: the face is 25% to 55% of the picture's width and its middle is near the centre.
  const rel = faceW / W, size = rel < 0.25 ? clamp01(rel / 0.25) : rel > 0.55 ? clamp01(1 - (rel - 0.55) / 0.25) : 1;
  const cx = (jl.x + jr.x) / 2 / W, cy = (top.y + chin.y) / 2 / H, centred = clamp01(1 - Math.hypot(cx - 0.5, (cy - 0.42) * 0.7) / 0.35);
  // Mouth closed: the lips are almost touching, so the drawn mouth has a neutral start.
  const mw = Math.hypot(mB.x - mA.x, mB.y - mA.y), closed = clamp01(1 - (Math.abs(lo.y - up.y) / mw) / 0.18);
  const sharp = sharpness(c);
  if (front < 0.6) notes.push("head turned"); if (upright < 0.6) notes.push("head tilted"); if (level < 0.5) notes.push("looking up or down");
  if (size < 0.6) notes.push(rel < 0.25 ? "face too small" : "face too close"); if (closed < 0.5) notes.push("mouth open"); if (sharp < 0.35) notes.push("blurry");
  const score = front * 0.25 + upright * 0.1 + level * 0.1 + size * 0.15 + centred * 0.1 + closed * 0.15 + sharp * 0.15;
  return { score, notes, mouth: { cx: (mA.x + mB.x) / 2, cy: (up.y + lo.y) / 2, w: mw, chinY: chin.y, jawL: jl.x, jawR: jr.x } };
}

function toCanvas(src: CanvasImageSource, sw: number, sh: number): HTMLCanvasElement {
  const k = Math.min(1, MAX_SIDE / Math.max(sw, sh)), c = document.createElement("canvas");
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = () => { v.removeEventListener("seeked", ok); resolve(); };
    v.addEventListener("seeked", ok); v.addEventListener("error", () => reject(new Error("This video could not be read.")), { once: true });
    v.currentTime = t;
  });
}

/** Picks the best avatar frame from a video or an image file. `onProgress` gets 0..1. */
export async function captureAvatar(file: File, onProgress?: (p: number) => void): Promise<Captured> {
  const lm = await makeLandmarker();
  const url = URL.createObjectURL(file);
  try {
    let best: { c: HTMLCanvasElement; s: FrameScore } | null = null, checked = 0, lastNotes: string[] = [];
    const consider = (c: HTMLCanvasElement) => { const s = scoreFrame(lm, c); checked++; lastNotes = s.notes; if (!best || s.score > best.s.score) best = { c, s }; };
    let source: "video" | "photo";
    if (file.type.startsWith("video/")) {
      source = "video";
      const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
      await new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej(new Error("This video could not be read. Use an MP4 or WebM.")); });
      await new Promise<void>((res, rej) => { if (v.readyState >= 2) res(); else { v.onloadeddata = () => res(); v.onerror = () => rej(new Error("This video could not be read. Use an MP4 or WebM.")); } });
      if (!v.videoWidth) throw new Error("The video has no picture.");
      if (Number.isFinite(v.duration) && v.duration > 0.5) {
        const n = Math.min(SAMPLES, Math.max(6, Math.floor(v.duration * 3)));
        for (let i = 0; i < n; i++) {
          await seek(v, Math.min(v.duration - 0.05, ((i + 0.5) / n) * v.duration));
          consider(toCanvas(v, v.videoWidth, v.videoHeight));
          onProgress?.((i + 1) / n);
        }
      } else {
        // Browser-made recordings (webm) have no length, so they cannot be jumped around in: play the video (muted, faster) and look at frames as they go by.
        v.playbackRate = 2; await v.play();
        let next = 0, spent = 0;
        await new Promise<void>((res) => {
          const tick = async () => {
            if (v.ended || spent >= SAMPLES * 2) return res();
            if (v.currentTime >= next && v.videoWidth) { consider(toCanvas(v, v.videoWidth, v.videoHeight)); next = v.currentTime + 0.45; spent++; onProgress?.(Math.min(1, spent / (SAMPLES * 0.6))); }
            setTimeout(tick, 120);
          };
          v.onended = () => res(); void tick();
        });
        v.pause();
        if (checked === 0) throw new Error("The video is too short or has no picture.");
      }
    } else if (file.type.startsWith("image/")) {
      source = "photo";
      const bm = await createImageBitmap(file);
      consider(toCanvas(bm, bm.width, bm.height)); bm.close(); onProgress?.(1);
    } else throw new Error("Choose a video (MP4, WebM, MOV) or a photo (JPG, PNG).");
    const pick = best as { c: HTMLCanvasElement; s: FrameScore } | null;
    if (!pick || pick.s.score === 0 || !pick.s.mouth) throw new Error(`No usable face was found${lastNotes.length ? ` (${lastNotes[0]})` : ""}. Use footage with one person facing the camera, with good light.`);
    return {
      dataUrl: pick.c.toDataURL("image/jpeg", 0.88), width: pick.c.width, height: pick.c.height, quality: Math.round(pick.s.score * 100) / 100,
      mouth: pick.s.mouth, framesChecked: checked, notes: pick.s.notes, source,
    };
  } finally { URL.revokeObjectURL(url); lm.close(); }
}
