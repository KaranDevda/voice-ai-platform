/**
 * Why cloned voices sounded blurry and noisy: the first 10 s of the raw recording was used as the reference (it can start with silence, a
 * breath, room noise or a clipped syllable), and the words sent with it came from a saved .ref.txt that was not guaranteed to match those
 * 10 s. Maya 2 copies whatever is in the reference, noise included, and a text that does not match the audio smears the speech.
 * This picks the cleanest pause-bounded 5-10 s stretch of speech (loud, steady, low noise floor, not clipped) and tidies it:
 * DC removed, rumble below 80 Hz cut, short fades, level set to a fixed peak. Not 16-bit mono PCM WAV: returned unchanged.
 */
export function cleanReference(wav: Uint8Array, minSeconds = 5, maxSeconds = 10): Uint8Array {
  const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (o: number) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  if (wav.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return wav;
  let rate = 0, channels = 0, bits = 0, pos = 12, start = -1, size = 0;
  while (pos + 8 <= wav.byteLength) {
    const name = tag(pos), len = dv.getUint32(pos + 4, true);
    if (name === "fmt ") { channels = dv.getUint16(pos + 10, true); rate = dv.getUint32(pos + 12, true); bits = dv.getUint16(pos + 22, true); }
    if (name === "data") { start = pos + 8; size = Math.min(len, wav.byteLength - start); break; }
    pos += 8 + len + (len % 2);
  }
  if (start < 0 || channels !== 1 || bits !== 16 || rate < 8000) return wav;
  const n = Math.floor(size / 2);
  if (n < rate * minSeconds) return wav;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = dv.getInt16(start + i * 2, true) / 32768;

  // Frame loudness (20 ms) and the noise floor (the quietest tenth of the recording).
  const fr = Math.round(rate * 0.02), frames = Math.floor(n / fr), rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) { let a = 0; for (let i = f * fr; i < (f + 1) * fr; i++) a += x[i]! * x[i]!; rms[f] = Math.sqrt(a / fr); }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const floor = Math.max(sorted[Math.floor(frames * 0.1)] ?? 0, 1e-4), thr = Math.max(floor * 3, 0.004);
  const cuts: number[] = [0];
  for (let f = 0; f < frames;) {
    if (rms[f]! < thr) { let g = f; while (g < frames && rms[g]! < thr) g++; if ((g - f) * 0.02 >= 0.15) cuts.push(Math.floor((f + g) / 2)); f = g; } else f++;
  }
  cuts.push(frames);
  const score = (a: number, b: number) => {
    const sec = (b - a) * 0.02; let speech = 0, voiced = 0, clipped = 0;
    for (let f = a; f < b; f++) if (rms[f]! >= thr) { speech += rms[f]!; voiced++; }
    for (let i = a * fr; i < b * fr; i++) if (Math.abs(x[i]!) > 0.98) clipped++;
    if (voiced < 25) return -1; // under half a second of speech
    const snr = Math.min(40, 20 * Math.log10(speech / voiced / floor));
    return snr + Math.min(1, voiced / (b - a)) * 10 - (clipped / ((b - a) * fr)) * 4000 - Math.abs(sec - 8) * 0.5;
  };
  let best: [number, number] | null = null, bestScore = -Infinity;
  for (let i = 0; i < cuts.length; i++) for (let j = i + 1; j < cuts.length; j++) {
    const len = (cuts[j]! - cuts[i]!) * 0.02;
    if (len > maxSeconds) break;
    if (len < minSeconds) continue;
    const sc = score(cuts[i]!, cuts[j]!);
    if (sc > bestScore) { bestScore = sc; best = [cuts[i]!, cuts[j]!]; }
  }
  if (!best) { // no pause-bounded stretch of the right length: take the best fixed window instead
    const w = Math.round(8 / 0.02);
    for (let a = 0; a + w <= frames; a += 10) { const sc = score(a, a + w); if (sc > bestScore) { bestScore = sc; best = [a, a + w]; } }
  }
  if (!best) return wav;

  // Tidy: remove DC, cut rumble below ~80 Hz (one-pole high-pass), fade the ends, set a fixed level.
  const seg = x.slice(best[0] * fr, best[1] * fr), m = seg.length;
  let mean = 0; for (let i = 0; i < m; i++) mean += seg[i]!; mean /= m;
  const k = Math.exp((-2 * Math.PI * 80) / rate); let py = 0, px = 0, peak = 1e-6;
  for (let i = 0; i < m; i++) { const v = seg[i]! - mean; py = k * (py + v - px); px = v; seg[i] = py; peak = Math.max(peak, Math.abs(py)); }
  const gain = Math.min(8, 0.7 / peak), fade = Math.round(rate * 0.03);
  const out = new Uint8Array(44 + m * 2), od = new DataView(out.buffer);
  out.set(wav.subarray(0, 4), 0); od.setUint32(4, 36 + m * 2, true); out.set(wav.subarray(8, 12), 8);
  out.set(new TextEncoder().encode("fmt "), 12); od.setUint32(16, 16, true); od.setUint16(20, 1, true); od.setUint16(22, 1, true);
  od.setUint32(24, rate, true); od.setUint32(28, rate * 2, true); od.setUint16(32, 2, true); od.setUint16(34, 16, true);
  out.set(new TextEncoder().encode("data"), 36); od.setUint32(40, m * 2, true);
  for (let i = 0; i < m; i++) {
    const g = gain * Math.min(1, i / fade, (m - 1 - i) / fade);
    od.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(seg[i]! * g * 32767))), true);
  }
  return out;
}
