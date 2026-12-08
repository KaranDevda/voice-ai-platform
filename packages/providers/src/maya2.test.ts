import { describe, expect, it } from "vitest";
import { createMaya2, maya2Text } from "./maya2";

const recording = new Uint8Array([1, 2, 3, 4]);

function fakeServer(voices: string[] = []) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  const fetchMock = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    calls.push({ url: path, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : undefined });
    if (path === "/v1/voices" && !init.method) return Response.json({ voices: voices.map((id) => ({ id })) });
    if (path === "/v1/voices") return Response.json({ id: "x" }, { status: 201 });
    if (path === "/v1/audio/speech") return new Response(new Uint8Array([0, 1, 2, 3, 4]), { status: 200 }); // odd length on purpose
    return new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, fetchMock };
}

describe("maya2", () => {
  it("picks Hindi when the text has Devanagari and English otherwise", () => {
    expect(maya2Text("नमस्ते, call back").language).toBe("hi");
    expect(maya2Text("Hello, how are you?").language).toBe("en");
  });

  it("registers the saved recording once, then speaks with that voice", async () => {
    const { calls, fetchMock } = fakeServer();
    const maya = createMaya2({ baseUrl: "http://gpu:8080/", token: "t", fetch: fetchMock, loadRecording: async () => recording });
    await maya.wav("Hello there", "abc-123");
    await maya.wav("Hello again", "abc-123");
    expect(calls.filter((c) => c.method === "POST" && c.url === "/v1/voices")).toHaveLength(1);
    const speech = calls.filter((c) => c.url === "/v1/audio/speech");
    expect(speech).toHaveLength(2);
    expect((speech[0]!.body as { voice: string; response_format: string }).voice).toBe("c_abc-123.v2");
    expect((speech[0]!.body as { response_format: string }).response_format).toBe("wav");
  });

  it("does not upload again when the server already has the voice", async () => {
    const { calls, fetchMock } = fakeServer(["c_abc-123.v2"]);
    const maya = createMaya2({ baseUrl: "http://gpu:8080", fetch: fetchMock, loadRecording: async () => recording });
    await maya.wav("Hi", "abc-123");
    expect(calls.some((c) => c.method === "POST" && c.url === "/v1/voices")).toBe(false);
  });

  it("says so plainly when a voice has no recording", async () => {
    const { fetchMock } = fakeServer();
    const maya = createMaya2({ baseUrl: "http://gpu:8080", fetch: fetchMock, loadRecording: async () => null });
    await expect(maya.wav("Hi", "nobody")).rejects.toThrow(/no saved recording/);
  });

  it("streams only whole 16-bit samples", async () => {
    const { fetchMock } = fakeServer(["c_abc.v2"]);
    const maya = createMaya2({ baseUrl: "http://gpu:8080", fetch: fetchMock });
    const parts: Uint8Array[] = [];
    for await (const c of maya.pcm("Hi", "abc")) parts.push(c);
    expect(parts.every((p) => p.length % 2 === 0)).toBe(true);
  });
});

import { trimWav } from "./maya2";
import { describe as d2, it as i2, expect as e2 } from "vitest";
d2("trimWav", () => {
  const make = (seconds: number) => {
    const rate = 16000, n = seconds * rate * 2, b = new Uint8Array(44 + n), dv = new DataView(b.buffer);
    b.set([82, 73, 70, 70], 0); dv.setUint32(4, 36 + n, true); b.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); b.set([100, 97, 116, 97], 36); dv.setUint32(40, n, true);
    return b;
  };
  i2("cuts a 52 s recording to 10 s with a valid header", () => {
    const out = trimWav(make(52));
    e2(out.byteLength).toBe(44 + 10 * 16000 * 2);
    e2(new DataView(out.buffer).getUint32(40, true)).toBe(10 * 16000 * 2);
  });
  i2("leaves a short recording alone", () => { const w = make(5); e2(trimWav(w)).toBe(w); });
});

import { cleanReference } from "./maya2";
d2("cleanReference", () => {
  const rate = 24000;
  /** 1 s of hiss, then 3 sentences of a steady tone with pauses, the first sentence noisy and clipped. */
  const build = () => {
    const pcm: number[] = [];
    const tone = (sec: number, amp: number, noise: number, clip = false) => { for (let i = 0; i < sec * rate; i++) { let v = amp * Math.sin((2 * Math.PI * 180 * i) / rate) * (0.6 + 0.4 * Math.sin(i / 900)) + (Math.random() - 0.5) * noise; if (clip) v = Math.max(-1, Math.min(1, v * 6)); pcm.push(Math.round(v * 32767)); } };
    const hush = (sec: number) => { for (let i = 0; i < sec * rate; i++) pcm.push(Math.round((Math.random() - 0.5) * 0.004 * 32767)); };
    hush(1); tone(6, 0.3, 0.25, true); hush(0.5); tone(7, 0.35, 0.003); hush(0.5); tone(6, 0.3, 0.003); hush(0.5);
    const b = new Uint8Array(44 + pcm.length * 2), dv = new DataView(b.buffer);
    b.set([82, 73, 70, 70], 0); dv.setUint32(4, 36 + pcm.length * 2, true); b.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); b.set([100, 97, 116, 97], 36); dv.setUint32(40, pcm.length * 2, true);
    pcm.forEach((v, i) => dv.setInt16(44 + i * 2, v, true));
    return b;
  };
  i2("skips the noisy clipped opening and returns a clean 5-10 s clip at a fixed level", () => {
    const out = cleanReference(build()), dv = new DataView(out.buffer);
    const n = dv.getUint32(40, true) / 2;
    e2(n / rate).toBeGreaterThanOrEqual(5); e2(n / rate).toBeLessThanOrEqual(10);
    let peak = 0, clipped = 0; for (let i = 0; i < n; i++) { const v = Math.abs(dv.getInt16(44 + i * 2, true)); peak = Math.max(peak, v); if (v > 32000) clipped++; }
    e2(peak / 32767).toBeGreaterThan(0.6); e2(peak / 32767).toBeLessThan(0.75); e2(clipped).toBe(0);
  });
  i2("returns anything that is not 16-bit mono WAV unchanged", () => { const junk = new Uint8Array([1, 2, 3, 4]); e2(cleanReference(junk)).toBe(junk); });
});
