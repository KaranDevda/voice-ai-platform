import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { getVoiceSampleForEngine, resolveCallVoice } from "@voiceai/db";
import { hinglishToDevanagari } from "@voiceai/providers";
import { speakableNumbers, spellOutHindiNumbers } from "@voiceai/shared";
import { voicesDir } from "@/lib/providers";
import { assertSameOrigin, getDb, requireUser } from "@/lib/server";

/** The IndicF5 server's link (INDICF5_URL from the Colab notebook), from the environment or the local `.indicf5-url` file. */
async function indicLink(): Promise<string> {
  const v = (process.env.INDICF5_URL?.trim() || (await readFile(join(process.cwd(), ".indicf5-url"), "utf8").catch(() => ""))).trim();
  return /^https?:\/\/[^/]+\/.+/.test(v) ? v : "";
}

/** Is the Hindi cloning server set up and answering? */
export async function GET() {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const link = await indicLink();
  if (!link) return Response.json({ ready: false, reason: "not_configured" });
  const ok = await fetch(`${new URL(link).origin}/health`, { signal: AbortSignal.timeout(6000) }).then((r) => r.ok, () => false);
  return Response.json({ ready: ok, reason: ok ? "" : "not_answering" });
}

const body = z.object({ text: z.string().trim().min(1).max(3000), voice: z.string().regex(/^profile:[0-9a-f-]{36}$/i) });

/**
 * Hindi speech in a cloned person's voice with IndicF5: the voice's own consented reference recording (and what it says) are sent to the
 * IndicF5 server, which speaks the text in that voice. Used by the Avatars page whenever the script is Hindi.
 */
export async function POST(req: Request) {
  if (!(await assertSameOrigin())) return Response.json({ error: "bad_origin" }, { status: 403 });
  const user = await requireUser();
  if (user instanceof Response) return user;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_request" }, { status: 400 });
  const link = await indicLink();
  if (!link) return Response.json({ error: "not_configured", message: "The IndicF5 Hindi voice server is not set up." }, { status: 503 });

  let profile: Awaited<ReturnType<typeof resolveCallVoice>>;
  try { profile = await resolveCallVoice(getDb(), user.orgId, { voiceProfileId: parsed.data.voice.slice(8) }); }
  catch { return Response.json({ error: "voice", message: "This voice is not available." }, { status: 409 }); }

  const id = profile.providerVoiceId;
  const refWav = await readFile(join(voicesDir(), `${id}.ref.wav`)).catch(() => null)
    ?? (await getVoiceSampleForEngine(getDb(), user.orgId, id).then((a) => (a ? Buffer.from(a) : null)).catch(() => null));
  const refText = (await readFile(join(voicesDir(), `${id}.ref.txt`), "utf8").catch(() => "")).trim();
  if (!refWav) return Response.json({ error: "no_reference", message: "This voice has no saved reference recording. Record it again in Voice clone." }, { status: 409 });
  if (!refText) return Response.json({ error: "no_reference_text", message: "This voice's reference recording has no transcript saved, which IndicF5 needs." }, { status: 409 });

  const text = spellOutHindiNumbers(speakableNumbers(hinglishToDevanagari(parsed.data.text)));
  const { origin, pathname } = new URL(link);
  const res = await fetch(`${origin}${pathname.replace(/\/$/, "")}/tts`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, ref_wav: Buffer.from(refWav).toString("base64"), ref_text: refText }),
    signal: AbortSignal.timeout(300_000),
  }).catch(() => null);
  if (!res) return Response.json({ error: "not_answering", message: "The IndicF5 server is not answering (the Colab notebook may have stopped)." }, { status: 502 });
  if (!res.ok) return Response.json({ error: "failed", message: `IndicF5 failed: ${(await res.text().catch(() => "")).slice(0, 200)}` }, { status: 502 });
  return new Response(await res.arrayBuffer(), { headers: { "content-type": "audio/wav", "cache-control": "private, no-store" } });
}
