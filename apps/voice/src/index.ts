import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { z } from "zod";
import { signVoiceToken, verifyVoiceToken, type AuthUser, type VoiceTokenClaims } from "@voiceai/auth";
import { CALL_BLOCK_MESSAGES, normalizePhone } from "@voiceai/shared";
import { asc, eq } from "drizzle-orm";
import { checkOutboundCall, saveCallBooking, startPlatformSecrets, createDb, getVoiceSampleForEngine, findLeadIdByPhone, getAgentConfig, getCampaignAgentProfile, getLeadPhone, getPhoneConfig, getHandoffTimeoutSeconds, getSmsSettings, loadAuthUser, queueSmsToLead, recordInboundSms, requestCallback, writeAudit, reportMachine, getCampaignAudio, saveAiCall, resolveCallVoice, searchKnowledge, isCampaignCallerId, type Db, withOrg, smsMessages } from "@voiceai/db";
import {
  createAskG1, createMaya2, createDeepgramLive, createPlivo, embeddingsFromEnv, parsePlivoStreamMessage, plivoClearAudio, plivoDialXml, plivoHangupXml, plivoSpeakHangupXml, plivoMenuXml, plivoPlayAudio, plivoPlayXml, plivoStreamXml, verifyPlivoSignature, createDeepgramTts, createElevenLabsTts, createLocalWhisper, createPocketTts, mulawToPcm16, isBuiltInPocketVoice, signVoiceFileId,
  kokoroHindiVoiceFor, stockVoiceById, voiceFileStem, type LlmAdapter, type PocketLanguage, type SttAdapter,
} from "@voiceai/providers";
import { sendEmail, smtpFromEnv } from "@voiceai/providers";
import { chatterboxEngine, maya2Engine, elevenLabsPcmEngine, mulawAdapterAsPcm, mulawAdapterEngine, pocketMulawEngine, pocketPcmEngine, withProsody, withLiveProsody } from "./engines";
import { MulawTo16k } from "./telephony-audio";
import { expandServiceOverviewQuery, hindiToEnglishKeywords, relevantExcerpt, unknownPlanReply } from "./knowledge";
import { languageNote, sessionLanguageRule } from "./language";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { allowedOrigins, originAllowed } from "./origins";
import { HANDOFF_HINDI, PRACTICE_HANDOFF_ENGLISH, PRACTICE_HANDOFF_HINDI } from "./handoff";
import { withFailover } from "./llm-failover";
import { speakerNote, type Gender } from "./gender";
import { Conversation, primeAck, type ServerEvent, type TtsEngine } from "./pipeline";
import { ackFor } from "./ack";
import { BookingFlow, todayNote, type Booking } from "./booking";
import { googleClientFromEnv, openAvailability, syncBookingToCalendar, type OrgAvailability } from "./calendar";
import { FALLBACK, FALLBACK_HI, GREETING, GREETING_HI, GREETING_HINGLISH, systemPromptFor, voiceRulesFor } from "./prompt";

// Paths are relative to this file, never to the folder the service was started from: starting it from the wrong folder used to run it
// without its keys or voice files.
const APP_DIR = fileURLToPath(new URL("..", import.meta.url));
const REPO_DIR = fileURLToPath(new URL("../../..", import.meta.url));
try { process.loadEnvFile(join(APP_DIR, ".env.local")); } catch { /* keys can also come from the real environment */ }
const env = (k: string) => process.env[k]?.trim() || undefined;
const embeddingProvider = embeddingsFromEnv();
const PROFILE_STOP_WORDS = new Set(["the", "and", "for", "are", "you", "your", "what", "how", "does", "can", "with", "that", "this", "have", "has", "from", "about", "much", "many", "per", "tell", "please"]);

function profileKnowledgeMatches(content: string, query: string, profileName: string): string[] {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((term) => !PROFILE_STOP_WORDS.has(term));
  if (!terms.length) return [];
  return content.split(/\n{2,}/).map((text, index) => ({
    text: text.trim(),
    index,
    score: terms.reduce((n, term) => n + (text.toLowerCase().includes(term) ? 1 : 0), 0),
  })).filter((row) => row.text && row.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 2)
    .map((row) => `${profileName}: ${relevantExcerpt(row.text, query)}`);
}

const PORT = Number(env("PORT") ?? 4001);
const TOKEN_KEY = env("VOICE_TOKEN_SECRET") ?? env("SESSION_SECRET");
const FILE_KEY = env("VOICE_FILE_SECRET") ?? env("SESSION_SECRET");
const ORIGINS = allowedOrigins(env("WEB_ORIGIN"));
/**
 * Where clone voice files are fetched from: the web app. WEB_BASE_URL if set, otherwise the first allowed address that
 * answers (the web app may be on port 3000 or 3001). Looked up once per call so a restarted web app is found.
 */
// 127.0.0.1, never "localhost": the Pocket TTS server given a localhost address for a voice file speaks the Hindi voice as humming (clear with 127.0.0.1; measured 9 Dec 2026).
const numeric = (u: string) => u.replace(/\/$/, "").replace("//localhost", "//127.0.0.1");
let webBase = numeric(env("WEB_BASE_URL") ?? "http://127.0.0.1:3000");
async function findWebBase(): Promise<void> {
  if (env("WEB_BASE_URL")) return;
  for (const o of ORIGINS) {
    if (await fetch(`${o}/login`, { method: "HEAD", signal: AbortSignal.timeout(800) }).then((r) => r.ok, () => false)) { webBase = numeric(o); return; }
  }
}
const MAX_SESSIONS = Number(env("MAX_SESSIONS") ?? 20);
const MAX_CALL_MS = Number(env("MAX_CALL_MINUTES") ?? 15) * 60_000;
const MAX_FRAME = 64 * 1024;

let db: Db | null = null;
const getDb = () => (db ??= createDb(env("DATABASE_URL") ?? (() => { throw new Error("DATABASE_URL is not set"); })()).db);

type Say = (e: ServerEvent) => void;

/** One TTS client per call, so a "this voice has no Hindi yet" warning reaches the right caller. */
const pocket = (say?: Say) => {
  const baseUrl = env("POCKET_TTS_URL");
  if (!baseUrl) throw new Error("POCKET_TTS_URL is not set (run pnpm dev:tts)");
  const kokoro = env("KOKORO_URL");
  const hi = kokoro ? undefined : env("POCKET_TTS_HI_URL");
  const fileUrl = (id: string, l: PocketLanguage) => {
    const stem = voiceFileStem(id, l);
    return `${webBase}/api/internal/voice-files/${signVoiceFileId(FILE_KEY ?? "", stem)}/${stem}.safetensors`;
  };
  return createPocketTts({
    baseUrl,
    kokoro: kokoro ? { baseUrl: kokoro } : undefined,
    convert: kokoro && env("VOICE_CONVERT_URL") ? { baseUrl: env("VOICE_CONVERT_URL")! } : undefined,
    onNotConverted: (_id, why) => say?.({ type: "notice", message: why === "no_fingerprint" ? "This voice has no voice fingerprint yet, so Hindi is spoken in the built-in Hindi voice. Clone it again, or use Add Hindi to an existing voice." : "The voice-conversion server is not answering, so Hindi is spoken in the built-in Hindi voice. Start it with pnpm dev:stack." }),
    languages: hi ? { hi: { baseUrl: hi, exportArgs: [] } } : undefined,
    voiceUrl: fileUrl,
    voiceAvailable: async (id, l) => (await fetch(fileUrl(id, l), { method: "HEAD", signal: AbortSignal.timeout(3000) })).ok,
    onVoiceMissing: (_id, l) => say?.({ type: "notice", message: `This voice has no ${l === "hi" ? "Hindi" : l} version yet, so a default ${l === "hi" ? "Hindi" : l} voice is speaking. Record the person again under Voice clone to add it.` }),
  });
};

/**
 * Who the AI listens to (local speech-to-text only):
 *  - close:  the person at the microphone. Quieter voices further away are ignored. Best in a room with other people.
 *  - anyone: every voice it can hear. Fine in a quiet room alone.
 *  - push:   only while the page is holding the talk button; the page sends silence otherwise.
 */
export type ListenMode = "close" | "anyone" | "push";

const nameHints = () => (env("STT_NAME_HINTS") ?? "").split(",").map((n) => n.trim()).filter(Boolean).slice(0, 40).join(", ");

/** Local Whisper when it is set up (free, on this machine); otherwise Deepgram's cloud. */
/** True when this call's speech-to-text is Deepgram (its end-of-speech signal comes after the transcript, so timings use its endpointing delay). */
function sttIsDeepgram(language: "en" | "hi" | "en-hi"): boolean {
  const whisper = (language === "en" ? env("WHISPER_URL_EN") : env("INDIC_STT_URL")) || env("WHISPER_URL");
  const viaDeepgram = env("STT_PROVIDER") === "deepgram" || (env("STT_HINDI") === "deepgram" && language !== "en");
  return viaDeepgram || !whisper;
}

function sttFor(listen: ListenMode, language: "en" | "hi" | "en-hi", log?: (line: string) => void): SttAdapter {
  // English calls can use a small English-only model (WHISPER_URL_EN): about five times faster to decode, but weaker on strong accents.
  const whisper = (language === "en" ? env("WHISPER_URL_EN") : env("INDIC_STT_URL")) || env("WHISPER_URL");
  // STT_HINDI=deepgram sends Hindi and mixed-language calls to Deepgram (nova-3 hears Hindi well and answers in about 0.3 s); English stays on the local model.
  const viaDeepgram = env("STT_PROVIDER") === "deepgram" || (env("STT_HINDI") === "deepgram" && language !== "en");
  if (!viaDeepgram && whisper) {
    // English callers often pause briefly between clauses; keep the longer VAD window and hold visibly incomplete text below.
    // Hindi and Hinglish speakers often pause briefly between clauses. 400 ms split product questions into tiny chunks,
    // where Whisper repeated its prompt words; keep more context per decode for the non-English paths.
    const endSilenceMs = Number(env("ENDPOINTING_MS") ?? (language === "en" ? 650 : 700));
    return createLocalWhisper({
      baseUrl: whisper,
      // A higher bar and a longer onset in "close" mode, so a nearby conversation does not start the AI talking or stop it.
      vad: listen === "close" ? { endSilenceMs, floor: 0.03, startMs: 200, minSpeechMs: 400 } : { endSilenceMs },
      closeMic: listen === "close" ? {} : undefined,
      // Names the recogniser has never heard (staff, products, places) written the way they should come out: STT_NAME_HINTS="Rohan Mehta, Sunita Sharma, रोहन मेहता".
      names: nameHints() || undefined,
      minConfidence: listen === "close" ? { avgLogprob: -0.85, noSpeechProb: 0.5 } : undefined, // only consulted for quieter-than-usual speech, so normal answers stay fast
      onTranscribed: (i) => { log?.(i.dropped ? `ignored (${i.dropped})${i.avgLogprob !== undefined ? `, confidence ${i.avgLogprob.toFixed(2)}` : ""}` : `transcribed ${i.speechMs} ms of speech in ${i.ms} ms`); },
    });
  }
  const key = env("DEEPGRAM_API_KEY");
  if (!key) throw new Error("No speech-to-text is configured (set WHISPER_URL, or DEEPGRAM_API_KEY)");
  return createDeepgramLive({ apiKey: key, endpointingMs: Number(env("ENDPOINTING_MS") ?? 300) });
}

/**
 * AskG1 is the main model. LOCAL_LLM_URL (a llama.cpp server running Llama 3.2, or any OpenAI-compatible service such as OpenRouter: URL https://openrouter.ai/api, LOCAL_LLM_KEY, LOCAL_LLM_MODEL) is the backup: when AskG1 cannot be reached
 * or is too slow to start answering, the backup answers instead and the page is told, so nobody mistakes it for AskG1.
 */
const askg1Shared = { inFlight: 0, downUntil: 0 };
function llm(say?: Say, choice?: { model: "default" | "openrouter"; openrouterModel: string }): LlmAdapter {
  const apiKey = env("ASKG1_API_KEY"), baseUrl = env("ASKG1_BASE_URL"), localUrl = env("LOCAL_LLM_URL");
  // Replies are one or two spoken sentences: 150 tokens caps a runaway answer without cutting a normal Hindi one (a cut-off tail is never spoken).
  const maxTokens = Number(env("ASKG1_MAX_TOKENS") ?? 150), temperature = Number(env("ASKG1_TEMPERATURE") ?? 0.3);
  const local = localUrl ? createAskG1({ apiKey: env("LOCAL_LLM_KEY") ?? "local", baseUrl: localUrl, model: env("LOCAL_LLM_MODEL") ?? "local", maxTokens, temperature }) : null;
  // LLM_PRIMARY=openrouter: OpenRouter answers every call (for example while AskG1 is down), without each organisation having to choose it.
  if (env("LLM_PRIMARY") === "openrouter" && choice?.model !== "openrouter") choice = { model: "openrouter", openrouterModel: env("OPENROUTER_MODEL") ?? choice?.openrouterModel ?? "openai/gpt-4o-mini" };
  // The organisation chose another model (Settings -> AI assistant): OpenRouter, with the small local model as backup when there is one.
  if (choice?.model === "openrouter") {
    const orKey = env("OPENROUTER_API_KEY") ?? (localUrl?.includes("openrouter.ai") ? env("LOCAL_LLM_KEY") : undefined);
    if (!orKey) say?.({ type: "notice", message: "This organisation chose an OpenRouter model, but no OpenRouter key is set on the server, so the default AI is answering." });
    else {
      const main = createAskG1({ apiKey: orKey, baseUrl: env("OPENROUTER_BASE_URL") ?? "https://openrouter.ai/api", model: choice.openrouterModel, maxTokens, temperature, responseTimeoutMs: Number(env("OPENROUTER_FIRST_TRY_MS") ?? 10_000) });
      const backup = local && !localUrl?.includes("openrouter.ai") ? local : null;
      return backup ? withFailover(main, backup, { firstTokenTimeoutMs: Number(env("OPENROUTER_FIRST_TOKEN_TIMEOUT_MS") ?? 6000), onBackup: (why) => console.warn(`OpenRouter skipped (${why}); the local model answered`) }) : main;
    }
  }
  // LLM_PRIMARY=local: the local model (Llama 3.2) is the main model, not only the backup. Much faster to start (about 0.1 s against seconds for AskG1) but less accurate, so it is a choice, off by default.
  if (env("LLM_PRIMARY") === "local" && local) return local;
  if (!apiKey || !baseUrl) {
    if (!local) throw new Error("AskG1 is not configured (ASKG1_API_KEY, ASKG1_BASE_URL)");
    say?.({ type: "notice", message: "AskG1 is not configured, so a small local model (Llama 3.2) is answering. It is less accurate than AskG1, especially in Hindi." });
    return local;
  }
  // AskG1 alone answers (no backup model), and it sometimes stalls for 10 to 30 s before recovering: wait for it instead of handing the call over.
  // A request that has not started after 12 s is sent again once (AskG1's stalls often clear within seconds), with 18 s more to start.
  const quick = createAskG1({ apiKey, baseUrl, model: env("ASKG1_MODEL"), maxTokens, temperature, responseTimeoutMs: Number(env("ASKG1_FIRST_TRY_MS") ?? 12_000) });
  const second = createAskG1({ apiKey, baseUrl, model: env("ASKG1_MODEL"), maxTokens, temperature, responseTimeoutMs: Number(env("ASKG1_SECOND_TRY_MS") ?? 18_000) });
  const askg1: LlmAdapter = {
    ...quick,
    async *chat(args) {
      let started = false;
      try { for await (const t of quick.chat(args)) { started = true; yield t; } return; } catch (e) { if (started || args.signal?.aborted) throw e; }
      console.warn("AskG1 did not start in time, asking again");
      yield* second.chat(args);
    },
  };
  if (!local) return askg1;
  let told = false;
  return withFailover(askg1, local, {
    firstTokenTimeoutMs: Number(env("ASKG1_FIRST_TOKEN_TIMEOUT_MS") ?? 8000),
    maxConcurrent: Number(env("ASKG1_MAX_CONCURRENT") ?? 3),
    shared: askg1Shared,
    onBackup: (why) => {
      console.warn(`AskG1 skipped (${why}); the local model answered`);
      if (told) return;
      told = true;
      say?.({ type: "notice", message: `AskG1 is not answering (${why}), so a small local model (Llama 3.2) is answering instead. It is less accurate than AskG1, especially in Hindi.` });
    },
  });
}

/** Reads the system prompt once while the greeting plays, so the caller's first question does not wait for a cold model. */
function warmUp(model: LlmAdapter, systemPrompt: string): void {
  if (env("ASKG1_WARMUP") === "off") return; // for measuring: does the head start help, or does it make the first question wait in line?
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  void (async () => {
    try { for await (const _ of model.chat({ messages: [{ role: "system", content: systemPrompt }, { role: "user", content: "Hello" }], signal: ac.signal })) break; } catch { /* only a head start */ }
    clearTimeout(timer);
  })();
}

/** Turns a voice choice into an engine. Cloned voices are checked against the database, so a withdrawn voice can never be used. */
async function engineFor(voice: string, user: VoiceTokenClaims, say: Say, language: "en" | "hi" | "en-hi" = "en", phone = false): Promise<TtsEngine> {
  if (voice.startsWith("pocket:")) {
    const name = voice.slice(7);
    if (!isBuiltInPocketVoice(name)) throw new Error("unknown built-in voice");
    // Built-in names: the male ones get a male Hindi voice, the rest a female one.
    const g: Gender = ["marius", "javert", "jean", "charles", "george", "paul", "michael"].includes(name) ? "male" : "female";
    return { ...(phone ? pocketMulawEngine : pocketPcmEngine)(pocket(say), name, kokoroHindiVoiceFor(g)), gender: g };
  }
  // "el:<ElevenLabs voice id>" or "el:<id>:male": a stock ElevenLabs voice, in English and Hindi, with no clone or database entry.
  if (voice.startsWith("el:")) {
    const [id, gender] = voice.slice(3).split(":");
    if (!id || !/^[A-Za-z0-9]{10,40}$/.test(id)) throw new Error("unknown ElevenLabs voice");
    const key = env("ELEVENLABS_API_KEY");
    if (!key) throw new Error("ELEVENLABS_API_KEY is not set");
    const g: Gender = gender === "male" ? "male" : "female";
    return { ...(phone ? mulawAdapterEngine(createElevenLabsTts({ apiKey: key }), id) : elevenLabsPcmEngine(key, id)), gender: g };
  }
  if (voice.startsWith("dg:")) {
    const id = voice.slice(3);
    const stock = stockVoiceById(id);
    if (!stock) throw new Error("unknown stock voice");
    const key = env("DEEPGRAM_API_KEY");
    if (!key) throw new Error("DEEPGRAM_API_KEY is not set");
    return { ...(phone ? mulawAdapterEngine : mulawAdapterAsPcm)(createDeepgramTts({ apiKey: key }), id), gender: stock.gender === "male" ? "male" : "female" };
  }
  if (voice.startsWith("profile:")) {
    const profile = await resolveCallVoice(getDb(), user.org, { voiceProfileId: voice.slice(8) });
    if (profile.provider === "pocket_tts" && env("KOKORO_URL") && language !== "en") {
      const voicesDir = env("POCKET_TTS_VOICES_DIR") ?? join(REPO_DIR, ".local/voices");
      const own = !!env("VOICE_CONVERT_URL") && existsSync(join(voicesDir, `${profile.providerVoiceId}.se.pt`));
      say({ type: "notice", message: own
        ? `Hindi and Hinglish are changed into ${profile.label}'s own voice, which adds about a second per sentence. English uses the clone.`
        : `Hindi and Hinglish are spoken by a built-in ${profile.gender} Hindi voice, not ${profile.label}'s own voice. English uses the clone.` });
    }
    const g: Gender = profile.gender === "male" ? "male" : "female";
    // MAYA2_URL set: every language is made by Maya 2 in the person's own voice, streamed (browser calls only). If it is not answering, fall through to the old engines.
    if (profile.provider === "pocket_tts" && env("MAYA2_URL") && !phone && (existsSync(join(env("POCKET_TTS_VOICES_DIR") ?? join(REPO_DIR, ".local/voices"), `${profile.providerVoiceId}.ref.wav`)) || !!(await getVoiceSampleForEngine(getDb(), user.org, profile.providerVoiceId)))) {
      const maya = createMaya2({ baseUrl: env("MAYA2_URL")!, token: env("MAYA2_TOKEN") });
      if (await maya.healthy()) {
        say({ type: "notice", message: `${profile.label} is speaking with Maya 2 (own voice, streamed).` });
        return { ...withProsody(maya2Engine(env("MAYA2_URL")!, profile.providerVoiceId, { token: env("MAYA2_TOKEN"), loadRecording: (id) => getVoiceSampleForEngine(getDb(), user.org, id), voicesDir: env("POCKET_TTS_VOICES_DIR") ?? join(REPO_DIR, ".local/voices") }), profile), gender: g };
      }
      say({ type: "notice", message: "Maya 2 is not answering, so the built-in voice engine is used." });
    }
    // CHATTERBOX_URL set and this person has a reference recording: Hindi and mixed calls are made directly in their own voice (browser calls only).
    if (profile.provider === "pocket_tts" && env("CHATTERBOX_URL") && language !== "en" && !phone && (existsSync(join(env("POCKET_TTS_VOICES_DIR") ?? join(REPO_DIR, ".local/voices"), `${profile.providerVoiceId}.ref.wav`)) || !!(await getVoiceSampleForEngine(getDb(), user.org, profile.providerVoiceId)))) {
      say({ type: "notice", message: `${profile.label}'s Hindi is made directly in their own voice (Chatterbox).` });
      return { ...withProsody(chatterboxEngine(env("CHATTERBOX_URL")!, profile.providerVoiceId, { token: env("CHATTERBOX_TOKEN"), loadRecording: (id) => getVoiceSampleForEngine(getDb(), user.org, id), voicesDir: env("POCKET_TTS_VOICES_DIR") ?? join(REPO_DIR, ".local/voices") }), profile), gender: g };
    }
    if (profile.provider === "pocket_tts") return { ...withProsody((phone ? pocketMulawEngine : pocketPcmEngine)(pocket(say), profile.providerVoiceId, kokoroHindiVoiceFor(profile.gender)), profile), gender: g };
    if (profile.provider === "elevenlabs") {
      const apiKey = env("ELEVENLABS_API_KEY");
      if (!apiKey) throw new Error("ELEVENLABS_API_KEY is not set");
      return { ...(phone ? mulawAdapterEngine : mulawAdapterAsPcm)(createElevenLabsTts({ apiKey }), profile.providerVoiceId), gender: g };
    }
    throw new Error("unsupported voice provider");
  }
  throw new Error("unknown voice");
}

const tuneMsg = z.object({ type: z.literal("tune"), speed: z.number().min(0.5).max(2).optional(), pitch: z.number().min(-6).max(6).optional() });
const start = z.object({
  type: z.literal("start"), language: z.enum(["en", "hi", "en-hi"]).default("en"), voice: z.string().min(1).max(120), greeting: z.boolean().default(true),
  listen: z.enum(["close", "anyone", "push"]).default("close"),
  /** Speed (1 = normal) and pitch (semitones) chosen on the Live page; can be changed again during the call with a "tune" message. */
  speed: z.number().min(0.5).max(2).optional(), pitch: z.number().min(-6).max(6).optional(),
  /** Set when this is an outbound call to a lead: Do Not Disturb, consent and calling hours are checked before anything is spoken. */
  leadId: z.string().uuid().optional(),
});

const app = express();
app.get("/healthz", (_req, res) => res.json({ ok: true, sessions: connections }));
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
const sessions = new Set<Conversation>();

/** Calls in progress that a supervisor may listen in on (and speak into). Keyed by call id; removed when the call ends. */
interface LiveCall { id: string; org: string; teamId: string | null; direction: string; startedAt: number; convo: Conversation; subs: Set<WebSocket>; audio?: { encoding: string; rate: number } }
const liveCalls = new Map<string, LiveCall>();
const fanOut = (l: LiveCall | null, data: string | Buffer) => { if (l) for (const s of l.subs) if (s.readyState === 1) s.send(data); };
/** Wraps a call's output so everything the AI says and plays is also sent to anyone listening in. Audio chunks are prefixed with 1 byte: 1 = AI audio, 2 = caller audio. */
function tapIo(get: () => LiveCall | null, io: { send: (e: ServerEvent) => void; sendAudio: (c: Uint8Array) => void }) {
  return {
    send: (e: ServerEvent) => { io.send(e); const l = get(); if (!l) return; if (e.type === "ready") l.audio = e.audio; fanOut(l, JSON.stringify(e)); },
    sendAudio: (c: Uint8Array) => { io.sendAudio(c); const l = get(); if (l?.subs.size) fanOut(l, Buffer.concat([Buffer.from([1]), c])); },
  };
}
const tapCaller = (l: LiveCall | null, frame: Uint8Array) => { if (l?.subs.size) fanOut(l, Buffer.concat([Buffer.from([2]), frame])); };
function registerLive(r: SessionRecord | null, convo: Conversation): LiveCall | null {
  if (!r) return null;
  const l: LiveCall = { id: r.callId, org: r.user.orgId, teamId: r.user.teamIds[0] ?? null, direction: r.direction, startedAt: r.startedAt.getTime(), convo, subs: new Set() };
  liveCalls.set(l.id, l);
  return l;
}
function unregisterLive(l: LiveCall | null) {
  if (!l) return;
  liveCalls.delete(l.id);
  for (const s of l.subs) s.close(1000, "call ended");
}
/** What a supervisor may do with a call: listening needs wide read access (or read access to the call's own team); speaking also needs permission to place calls. */
const canListen = (u: AuthUser, l: LiveCall) => u.permissions.includes("calls.read.all") || (u.permissions.includes("calls.read.team") && !!l.teamId && u.teamIds.includes(l.teamId));

app.get("/live-calls", async (req, res) => {
  const claims = TOKEN_KEY ? verifyVoiceToken(String(req.query.token ?? ""), TOKEN_KEY) : null;
  if (!claims) return void res.status(401).json({ error: "unauthorized" });
  const user = await loadAuthUser(getDb(), claims.org, claims.sub).catch(() => null);
  if (!user) return void res.status(401).json({ error: "unauthorized" });
  const calls = [...liveCalls.values()].filter((l) => l.org === claims.org && canListen(user, l))
    .map((l) => ({ id: l.id, direction: l.direction, startedAt: l.startedAt, listeners: l.subs.size }));
  res.set("cache-control", "no-store").json({ calls, canSpeak: user.permissions.includes("calls.place") });
});

/** A supervisor joins a live call: they hear both sides, read the transcript as it happens, and may have the AI say something. */
async function handleListen(ws: WebSocket, claims: VoiceTokenClaims, callId: string) {
  const l = liveCalls.get(callId);
  const user = l && l.org === claims.org ? await loadAuthUser(getDb(), claims.org, claims.sub).catch(() => null) : null;
  if (!l || !user || !canListen(user, l) || !liveCalls.has(callId)) return void ws.close(4404, "no such live call");
  l.subs.add(ws);
  const mayTalk = user.permissions.includes("calls.place");
  ws.send(JSON.stringify({ type: "joined", canSpeak: mayTalk, audio: l.audio ?? null }));
  void withOrg(getDb(), claims.org, (tx) => writeAudit(tx, { orgId: claims.org, actorUserId: claims.sub, action: "call.listen_in", entity: "live_call", after: { callId } })).catch(() => {});
  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary || !mayTalk) return;
    let m: { type?: string; text?: unknown };
    try { m = JSON.parse(data.toString()); } catch { return; }
    const text = typeof m.text === "string" ? m.text.trim().slice(0, 300) : "";
    if (m.type !== "say" || !text) return;
    l.convo.interject(text);
    void withOrg(getDb(), claims.org, (tx) => writeAudit(tx, { orgId: claims.org, actorUserId: claims.sub, action: "call.barge_in", entity: "live_call", after: { callId, characters: text.length } })).catch(() => {});
  });
  ws.on("close", () => l.subs.delete(ws));
  ws.on("error", () => ws.close());
}
/** Connections accepted and not yet closed. Counted from the moment they are accepted, because a call takes a moment to set up
 * and a burst of simultaneous calls would otherwise all pass the limit before any of them is counted. */
let connections = 0;

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://x");
  const refuse = (code: number, why: string) => { socket.write(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  const isPhone = url.pathname === "/plivo/stream";
  const isListen = url.pathname === "/listen";
  if (url.pathname !== "/stream" && !isPhone && !isListen) return refuse(404, "Not Found");
  // A browser must come from an allowed page. The phone carrier is not a browser: its audio stream is protected by the signed, short-lived token alone.
  if (!isPhone && !originAllowed(req.headers.origin, ORIGINS)) return refuse(403, "Forbidden");
  if (isPhone && !phoneReady()) return refuse(503, "Phone line not configured");
  const claims = TOKEN_KEY ? verifyVoiceToken(url.searchParams.get("token") ?? "", TOKEN_KEY) : null;
  if (!claims) return refuse(401, "Unauthorized");
  if (connections >= MAX_SESSIONS) return refuse(503, "Busy");
  connections++;
  socket.once("close", () => { connections--; }); // the socket, not the WebSocket: it also fires if the upgrade never completes
  wss.handleUpgrade(req, socket, head, (ws) => (isListen ? void handleListen(ws, claims, url.searchParams.get("call") ?? "") : isPhone ? handlePlivo(ws, claims, url.searchParams) : handle(ws, claims)));
});

/** Writes the finished call (log, transcript, and a hand-over audit entry) so it shows in the call logs. A call that fails to save is logged, never lost silently. */
async function saveCall(convo: Conversation, r: SessionRecord | null): Promise<void> {
  if (!r) return;
  const reason = convo.handoffReason();
  await saveAiCall(getDb(), r.user, {
    providerCallUuid: r.callId, direction: r.direction, source: r.direction === "outbound" ? "ai_outbound" : "ai_inbound",
    startedAt: r.startedAt, durationS: convo.durationMs() / 1000, segments: convo.transcript(), language: r.language,
    leadId: r.leadId, voiceProfileId: r.voiceProfileId, handoff: reason ? { reason } : undefined,
  });
}

interface SessionRecord { user: AuthUser; callId: string; startedAt: Date; language: string; direction: "inbound" | "outbound"; leadId?: string; voiceProfileId?: string }
interface StartParams { voice: string; language: "en" | "hi" | "en-hi"; greeting: boolean; listen: ListenMode; leadId?: string; opening?: string; speed?: number; pitch?: number }

/** The call may not go ahead (not allowed, or on the Do Not Disturb list). `code` is the WebSocket close code, `event` what the client is told. */
/**
 * A booking the caller confirmed: saved for the organisation (when this is a real signed-in session), the lead marked
 * "callback requested", the team e-mailed, and the page told. Practice calls without an organisation are only logged.
 */
async function storeBooking(b: Booking, c: { claims: VoiceTokenClaims; user: AuthUser | null; leadId?: string; callId: string; tag: string; say: Say; availability?: OrgAvailability | null }) {
  const when = b.at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  console.log(`[${c.tag}] booking ${b.changed ? "changed" : "made"}: ${b.name}, ${when} (India time)`);
  if (!env("DATABASE_URL") || !c.user) { c.say({ type: "notice", message: `Callback noted for ${b.name}, ${when}. (Practice call without an organisation: not saved.)` }); return; }
  try {
    const saved = await saveCallBooking(getDb(), c.claims.org, { callerName: b.name, scheduledFor: b.at, language: b.language, leadId: c.leadId ?? null, callId: c.callId, bookedByUserId: c.user.id, replacesEarlier: b.changed });
    // The booking is saved first; the calendar is a bonus that can fail without losing it (see calendar.ts).
    const cal = await syncBookingToCalendar(getDb(), c.claims.org, googleClientFromEnv(env), { bookingId: saved.id, name: b.name, at: b.at, language: b.language, phone: saved.leadPhone, email: saved.leadEmail, cancelledEventIds: saved.cancelledEventIds }, c.availability);
    c.say({ type: "notice", message: `Callback booked for ${b.name}, ${when} (India time). Saved${cal ? ", added to the calendar" : ""}, and the team will be told.` });
    const smtp = smtpFromEnv();
    if (smtp) for (const to of saved.notify) await sendEmail(smtp, { to, subject: `Callback booked: ${b.name}, ${when}`, text: `${b.name} asked for a call back on ${when} (India time) during an AI call${saved.leadName ? ` (lead: ${saved.leadName})` : ""}.\n\nThe caller heard: "${b.confirmation}"${cal?.link ? `\n\nCalendar event: ${cal.link}${cal.clash ? "\nWarning: it overlaps another event in the calendar." : ""}` : ""}\n\nPlease confirm with a meeting link.` }).catch((e) => console.error("booking e-mail failed:", e instanceof Error ? e.message : e));
  } catch (e) {
    console.error(`[${c.tag}] booking could not be saved:`, e instanceof Error ? e.message : e);
    c.say({ type: "notice", message: "The booking could not be saved. Please note it down." });
  }
}

class SessionRefused extends Error { constructor(public code: number, public event: ServerEvent) { super(event.type); } }

/**
 * Everything a call needs, the same for a browser and for a phone line: the voice, the organisation's own instruction and knowledge,
 * hand-over rules, Do Not Disturb / consent / calling-hours check for outbound calls, and the record that saves the call at the end.
 * `phone` selects 8 kHz µ-law output, which is what the carrier wants.
 */
async function buildSession(
  claims: VoiceTokenClaims, p: StartParams, io: { send: Say; sendAudio: (chunk: Uint8Array) => void },
  o: { phone: boolean; direction: "inbound" | "outbound"; callId?: string },
): Promise<{ convo: Conversation; record: SessionRecord | null; tune: (x: { speed?: number; pitch?: number }) => void }> {
  const tag = claims.sub.slice(0, 8);
  const voice = p.voice || claims.voice || "pocket:alba";
  const user = env("DATABASE_URL") ? await loadAuthUser(getDb(), claims.org, claims.sub).catch(() => null) : null;
  const campaignProfile = claims.agentProfileId
    ? await getCampaignAgentProfile(getDb(), claims.org, claims.agentProfileId)
    : null;
  if (claims.agentProfileId && !campaignProfile) throw new SessionRefused(4006, { type: "error", message: "The selected campaign agent profile is unavailable." });
  // Outbound: never place the call to a person who must not be called (SOP: DND, consent, 9am to 9pm India time).
  if (p.leadId) {
    if (!user?.permissions.includes("calls.place")) throw new SessionRefused(4004, { type: "error", message: "You are not allowed to place calls." });
    const check = await checkOutboundCall(getDb(), user, p.leadId);
    if (!check.allowed) {
      console.log(`[${tag}] outbound call blocked: ${check.reason}`);
      throw new SessionRefused(4005, { type: "blocked", reason: check.reason, message: CALL_BLOCK_MESSAGES[check.reason] });
    }
  }
  await findWebBase();
  const tts = withLiveProsody(await engineFor(voice, claims, io.send, p.language, o.phone));
  tts.tune({ speed: p.speed, pitch: p.pitch });
  const ttsCacheKey = () => `${voice}|${p.language}|${o.phone ? "phone" : "web"}${tts.variant ? `|${tts.variant}` : ""}`;
  tts.cacheKey = ttsCacheKey();
  const tune = (x: { speed?: number; pitch?: number }) => { tts.tune(x); tts.cacheKey = ttsCacheKey(); };
  if (env("ACK") !== "off") for (const w of p.language === "en" ? ["Sure."] : p.language === "hi" ? ["जी।"] : ["Sure.", "जी।"]) void primeAck(tts, w);
  // The organisation's own AI instruction and greeting (Settings), and its knowledge base, when this is a real signed-in user.
  let systemPrompt = systemPromptFor(p.language), greeting = GREETING, disclosure = "This call may be recorded.";
  let ground: ((text: string, previous?: string) => Promise<string[]>) | undefined;
  let handoff: ConstructorParameters<typeof Conversation>[0]["handoff"];
  let aiChoice: { model: "default" | "openrouter"; openrouterModel: string } | undefined;
  if (user?.permissions.includes("studio.use")) {
    const cfg = await getAgentConfig(getDb(), user);
    aiChoice = {
      model: claims.aiModel ?? cfg.model,
      openrouterModel: claims.aiModel === "openrouter" ? claims.openrouterModel ?? cfg.openrouterModel : cfg.openrouterModel,
    };
    systemPrompt = `${cfg.systemPrompt}\n\n${voiceRulesFor(p.language)}`;
    greeting = `${cfg.disclosure} ${cfg.greeting}`.trim();
    disclosure = cfg.disclosure; // an A/B opening line replaces the greeting but never the AI and recording notice
    handoff = {
      enabled: { person: true, complaint: cfg.handoffOnComplaint, payment: cfg.handoffOnPayment },
      message: o.phone ? { en: cfg.handoffMessage, hi: HANDOFF_HINDI } : { en: PRACTICE_HANDOFF_ENGLISH, hi: PRACTICE_HANDOFF_HINDI },
    };
    const lookup = async (text: string) => {
      // The knowledge base is English and matched by words, so a Hindi question is searched by its English keywords.
      const query = expandServiceOverviewQuery(hindiToEnglishKeywords(text)); // English words in the question, plus glossary words for Hindi and Hinglish
      if (query && query !== text.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, "").trim()) console.log(`[${tag}] searching the knowledge base for: ${query}`);
      if (!query) return [];
      let embedding: number[] | undefined;
      if (embeddingProvider) {
        try {
          embedding = (await embeddingProvider.embed([query]))[0];
        } catch (e) {
          console.warn(`[${tag}] knowledge embeddings unavailable; using keyword search: ${e instanceof Error ? e.message : e}`);
        }
      }
      return (await searchKnowledge(getDb(), user, query, 2, embedding)).map((r) => `${r.title}: ${relevantExcerpt(r.content, query)}`);
    };
    // A follow-up such as "and the other ones?" (or a garbled one) finds nothing by itself: search again with what they asked before.
    ground = async (text, previous) => {
      const found = await lookup(text);
      return found.length || !previous ? found : lookup(`${previous} ${text}`);
    };
  }
  if (campaignProfile) {
    systemPrompt = `${campaignProfile.instructions}\n\n${voiceRulesFor(p.language)}`;
    const lookup = (text: string) => {
      const query = expandServiceOverviewQuery(hindiToEnglishKeywords(text));
      return query ? profileKnowledgeMatches(campaignProfile.knowledgeText, query, campaignProfile.name) : [];
    };
    ground = async (text, previous) => {
      const found = lookup(text);
      return found.length || !previous ? found : lookup(`${previous} ${text}`);
    };
  }
  // The worker-issued token can override the organisation-wide model for this campaign, even if the campaign creator
  // has call permission without Studio permission. The token is signed server-side and contains no provider secret.
  if (claims.aiModel) aiChoice = { model: claims.aiModel, openrouterModel: claims.openrouterModel ?? "openai/gpt-4o-mini" };
  if (tts.gender) systemPrompt += speakerNote(tts.gender);
  systemPrompt += sessionLanguageRule(p.language);
  const model = llm(io.send, aiChoice);
  warmUp(model, systemPrompt);
  const callId = o.callId ?? randomUUID();
  // Callbacks and demos are booked by a small state machine (name, then day, then time; one confirmation), saved, and the team told.
  // With Google Calendar connected, only free times inside working hours are accepted; the busy list loads in the background, so the call never waits on it.
  const availability = user && env("DATABASE_URL") ? await openAvailability(getDb(), claims.org, googleClientFromEnv(env)).catch(() => null) : null;
  const booking = new BookingFlow({ language: p.language, availability: availability ?? undefined, onBooked: (b) => void storeBooking(b, { claims, user, leadId: p.leadId, callId, tag, say: io.send, availability }) });
  const convo = new Conversation({
    holdUnfinishedMs: Number(env("TURN_HOLD_MS") ?? 350), // give an unfinished English, Hindi, or Hinglish clause a short chance to continue
    stt: sttFor(p.listen, p.language, (l) => console.log(`[${tag}] ${l}`)),
    llm: model, tts, language: p.language, systemPrompt, ground, noInventedPrices: !ground, ack: env("ACK") === "off" ? undefined : (t) => ackFor(t, p.language, true), handoff, booking,
    // Rides on the newest caller line (the system prompt stays the same, so the model keeps it cached): today's date in India,
    // the caller's name as first heard (so it is never spelled two ways), the booking state, and the reply language.
    turnNote: (a, b) => [todayNote(), booking.modelNote(), languageNote(a, b, p.language)].filter(Boolean).join("\n"),
    speechEndLagMs: sttIsDeepgram(p.language) ? Number(env("ENDPOINTING_MS") ?? 300) : 0,
    greeting: p.greeting ? (p.opening ? `${disclosure} ${p.opening}`.trim() : p.language === "hi" ? GREETING_HI : p.language === "en-hi" ? GREETING_HINGLISH : greeting) : undefined,
    resumeAfterHandoff: !o.phone,
    // Phone calls stop on the caller's voice. Browser calls with Deepgram confirm interruptions with recognised words (to avoid speaker echo); local
    // Whisper sends no partial words, so waiting for words meant waiting for the whole reply to be transcribed (seconds). The browser mic has
    // echo cancellation on, so the voice detector stops the AI within ~0.1-0.2 s. BROWSER_BARGE=words brings the old behaviour back.
    bargeOnVoice: o.phone || (!sttIsDeepgram(p.language) && env("BROWSER_BARGE") !== "words"),
    fallback: p.language === "hi" ? FALLBACK_HI : FALLBACK, send: io.send, sendAudio: io.sendAudio, log: (l) => console.log(`[${tag}] ${l}`),
  });
  const record: SessionRecord | null = user?.permissions.includes("calls.place")
    ? { user, callId, startedAt: new Date(), language: p.language, direction: o.direction, leadId: p.leadId, voiceProfileId: voice.startsWith("profile:") ? voice.slice(8) : undefined }
    : null;
  return { convo, record, tune };
}

/** A finished call: stop the conversation, then save it. A call that fails to save is logged, never lost silently. */
function endSession(convo: Conversation, record: SessionRecord | null, tag: string) {
  sessions.delete(convo);
  void convo.close().then(() => saveCall(convo, record)).catch((e) => console.error("could not save the call:", e instanceof Error ? e.message : e));
  console.log(`[${tag}] session ended; ${sessions.size} active`);
}

/** A browser (Live page, Agent console). */
function handle(ws: WebSocket, claims: VoiceTokenClaims) {
  let convo: Conversation | null = null;
  let record: SessionRecord | null = null;
  let live: LiveCall | null = null;
  let tuneNow: ((x: { speed?: number; pitch?: number }) => void) | null = null;
  const send = (e: ServerEvent) => { if (ws.readyState === 1) ws.send(JSON.stringify(e)); };
  const startTimer = setTimeout(() => ws.close(4000, "no start message"), 5000);
  const limit = setTimeout(() => ws.close(4001, "call time limit"), MAX_CALL_MS);

  ws.on("message", async (data: RawData, isBinary: boolean) => {
    if (isBinary) { if (convo) { convo.pushAudio(data as Buffer); tapCaller(live, data as Buffer); } return; }
    let msg: unknown;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if ((msg as { type?: string })?.type === "stop") return void ws.close(1000);
    // Keypad presses from the browser practice call are accepted and ignored for now: there is no menu to drive here, and the digit is deliberately not logged (it may be a PIN).
    if ((msg as { type?: string })?.type === "dtmf") return;
    // Speed and pitch sliders on the Live page: heard from the next sentence on.
    if ((msg as { type?: string })?.type === "tune") { const t = tuneMsg.safeParse(msg); if (t.success) tuneNow?.(t.data); return; }
    if (convo) return;
    const parsed = start.safeParse(msg);
    if (!parsed.success) { send({ type: "error", message: "invalid start message" }); return void ws.close(4002, "bad start"); }
    clearTimeout(startTimer);
    try {
      const built = await buildSession(claims, parsed.data, tapIo(() => live, { send, sendAudio: (chunk) => { if (ws.readyState === 1) ws.send(chunk); } }), { phone: false, direction: parsed.data.leadId ? "outbound" : "inbound" });
      convo = built.convo; record = built.record; tuneNow = built.tune;
      live = registerLive(record, convo);
      sessions.add(convo);
      await convo.start();
      console.log(`[${claims.sub.slice(0, 8)}] session started (${parsed.data.voice || claims.voice}, ${parsed.data.language}, listening: ${parsed.data.listen}); ${sessions.size} active`);
    } catch (e) {
      if (e instanceof SessionRefused) { send(e.event); return void ws.close(e.code, e.event.type); }
      send({ type: "error", message: e instanceof Error ? e.message : String(e) });
      ws.close(4003, "could not start");
    }
  });
  ws.on("close", () => {
    clearTimeout(startTimer); clearTimeout(limit);
    unregisterLive(live);
    if (convo) endSession(convo, record, claims.sub.slice(0, 8));
  });
  ws.on("error", () => ws.close());
}

// ------------------------------------------------------------------------------------------------ the phone line (Plivo)

const PLIVO_ID = env("PLIVO_AUTH_ID"), PLIVO_TOKEN = env("PLIVO_AUTH_TOKEN");
/** The public https address Plivo reaches this service at (a tunnel in development). Plivo signs requests with the exact address it called. */
const PUBLIC_URL = env("PUBLIC_BASE_URL")?.replace(/\/$/, "");
const plivo = PLIVO_ID && PLIVO_TOKEN ? createPlivo({ authId: PLIVO_ID, authToken: PLIVO_TOKEN, baseUrl: env("PLIVO_API_BASE") }) : null;
const phoneReady = () => !!(plivo && PUBLIC_URL && TOKEN_KEY);
const callLanguage = z.enum(["en", "hi", "en-hi"]);

app.use("/plivo", express.urlencoded({ extended: false, limit: "64kb" }));

/** Only Plivo may call these: the request must carry a valid signature for the exact public address and form fields. */
function fromPlivo(req: express.Request): boolean {
  if (!PLIVO_TOKEN || !PUBLIC_URL) return false;
  return verifyPlivoSignature({
    url: `${PUBLIC_URL}${req.originalUrl}`, params: (req.body ?? {}) as Record<string, string>, nonce: req.header("x-plivo-signature-v3-nonce"),
    header: req.header("x-plivo-signature-v3"), authToken: PLIVO_TOKEN,
  });
}

/**
 * Plivo asks what to do when a call is answered (a call to our number, or one we placed). We answer with an instruction to open a
 * two-way audio stream to this service. Who is calling as is decided here and carried in a short-lived signed token.
 */
/** Opens the two-way audio stream to the AI for this call. Used straight from "answer", or after the caller chose "assistant" in the menu. */
function connectToAi(claims: VoiceTokenClaims, o: { lang?: string; lead?: string; callUuid?: string; from?: string; op?: string }) {
  const params = new URLSearchParams({
    token: signVoiceToken({ sub: claims.sub, org: claims.org, voice: claims.voice }, TOKEN_KEY!, 120),
    language: o.lang ?? callLanguage.catch("en-hi").parse(env("PLIVO_LANGUAGE")), call: o.callUuid ?? "", from: o.from ?? "",
    ...(o.lead ? { lead: o.lead } : {}), ...(o.op ? { op: o.op } : {}), direction: o.lead ? "outbound" : "inbound",
  });
  return plivoStreamXml(`${PUBLIC_URL!.replace(/^http/, "ws")}/plivo/stream?${params}`);
}

const menuQuery = z.object({ t: z.string().optional(), lead: z.string().uuid().optional(), lang: callLanguage.optional(), op: z.string().max(300).optional(), ca: z.string().uuid().optional() });
/** The identity a call runs as: a call we placed carries its own signed token; a call to our number runs as the configured service user. */
const claimsFor = (t?: string): VoiceTokenClaims | null => t ? verifyVoiceToken(t, TOKEN_KEY!) : env("PLIVO_ORG_ID") && env("PLIVO_AGENT_USER_ID")
  ? { sub: env("PLIVO_AGENT_USER_ID")!, org: env("PLIVO_ORG_ID")!, voice: env("PLIVO_VOICE") } : null;

/**
 * Plivo asks what to do when a call is answered (a call to our number, or one we placed). We answer with an instruction to open a
 * two-way audio stream to this service, or, when the organisation turned on its touch-tone menu, with the menu first.
 * Who is calling is decided here and carried in a short-lived signed token.
 */
app.post("/plivo/answer", async (req, res) => {
  if (!phoneReady()) return void res.status(503).type("text/plain").send("phone line not configured");
  if (!fromPlivo(req)) return void res.status(403).type("text/plain").send("bad signature");
  const body = req.body as Record<string, string>;
  const q = menuQuery.safeParse(req.query);
  if (!q.success) return void res.status(400).type("text/plain").send("bad request");
  const claims = claimsFor(q.data.t);
  if (!claims) return void res.type("text/xml").send(plivoHangupXml());
  // A campaign that plays a recording: no conversation, no menu. The person hears the file and the call ends.
  if (q.data.ca && q.data.t) return void res.type("text/xml").send(plivoPlayXml(`${PUBLIC_URL}/plivo/campaign-audio?${new URLSearchParams({ t: q.data.t, ca: q.data.ca })}`));
  const lang = q.data.lang ?? callLanguage.catch("en-hi").parse(env("PLIVO_LANGUAGE"));
  const ai = { lang: q.data.lang, lead: q.data.lead, callUuid: body.CallUUID, from: body.From, op: q.data.op };
  try {
    const cfg = await getPhoneConfig(getDb(), claims.org);
    if (cfg.menu.enabled && Object.keys(cfg.menu.options).length > 0) {
      const pass = new URLSearchParams({ ...(q.data.t ? { t: q.data.t } : {}), ...(q.data.lead ? { lead: q.data.lead } : {}), ...(q.data.lang ? { lang: q.data.lang } : {}), ...(q.data.op ? { op: q.data.op } : {}) });
      const audioT = signVoiceToken({ sub: claims.sub, org: claims.org, voice: claims.voice }, TOKEN_KEY!, 900);
      return void res.type("text/xml").send(plivoMenuXml({
        audioUrl: `${PUBLIC_URL}/plivo/menu-audio?${new URLSearchParams({ t: audioT, lang })}`,
        actionUrl: `${PUBLIC_URL}/plivo/menu?${pass}`, fallbackUrl: `${PUBLIC_URL}/plivo/menu?${pass}`, validDigits: Object.keys(cfg.menu.options).join(""),
      }));
    }
  } catch (e) { console.error("menu settings could not be read, connecting straight to the AI:", e instanceof Error ? e.message : e); }
  res.type("text/xml").send(connectToAi(claims, ai));
});

/** The caller pressed a key (or nothing). The key decides: the assistant, a person, or hang up. Anything else goes to the assistant. */
app.post("/plivo/menu", async (req, res) => {
  if (!phoneReady()) return void res.status(503).type("text/plain").send("phone line not configured");
  if (!fromPlivo(req)) return void res.status(403).type("text/plain").send("bad signature");
  const body = req.body as Record<string, string>;
  const q = menuQuery.safeParse(req.query);
  const claims = q.success ? claimsFor(q.data.t) : null;
  if (!q.success || !claims) return void res.type("text/xml").send(plivoHangupXml());
  const cfg = await getPhoneConfig(getDb(), claims.org).catch(() => null);
  const choice = cfg?.menu.options[(body.Digits ?? "").trim()] ?? "ai";
  console.log(`[phone menu] key "${(body.Digits ?? "").trim() || "none"}" -> ${choice}`);
  if (choice === "hangup") return void res.type("text/xml").send(plivoHangupXml());
  if (choice === "person") {
    const to = cfg?.handoffNumber || env("PLIVO_HANDOFF_NUMBER");
    if (!to) return void res.type("text/xml").send(plivoSpeakHangupXml(handoffUnavailable(q.data.lang ?? "en-hi")));
    const timeoutS = await getHandoffTimeoutSeconds(getDb(), claims.org).catch(() => 30);
    const actionUrl = `${PUBLIC_URL}/plivo/handoff-result?${new URLSearchParams({ org: claims.org, lang: q.data.lang ?? "en-hi" })}`;
    return void res.type("text/xml").send(plivoDialXml(to, { timeoutS, actionUrl }));
  }
  res.type("text/xml").send(connectToAi(claims, { lang: q.data.lang, lead: q.data.lead, callUuid: body.CallUUID, from: body.From, op: q.data.op }));
});

/** The menu prompt as an audio file, spoken by our own voice (never a cloud voice). Cached; the address carries a short-lived signed token. */
const menuAudio = new Map<string, Buffer>();
app.get("/plivo/menu-audio", async (req, res) => {
  const claims = verifyVoiceToken(String(req.query.t ?? ""), TOKEN_KEY!);
  const lang = callLanguage.safeParse(req.query.lang);
  if (!claims || !lang.success) return void res.status(403).type("text/plain").send("forbidden");
  try {
    const cfg = await getPhoneConfig(getDb(), claims.org);
    const text = lang.data === "en" ? cfg.menu.prompt : cfg.menu.promptHi || cfg.menu.prompt;
    const voice = claims.voice || env("PLIVO_VOICE") || "pocket:alba";
    const key = `${claims.org}|${voice}|${lang.data}|${text}`;
    let wav = menuAudio.get(key);
    if (!wav) {
      const tts = await engineFor(voice, claims, () => {}, lang.data, true);
      const parts: Uint8Array[] = [];
      for await (const c of tts.speak(text, AbortSignal.timeout(30_000))) parts.push(c);
      const bytes = Buffer.concat(parts);
      const pcm = tts.encoding === "mulaw" ? mulawToPcm16(bytes) : new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~1)));
      const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), h = Buffer.alloc(44), rate = tts.rate;
      h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
      h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
      wav = Buffer.concat([h, data]);
      if (menuAudio.size > 50) menuAudio.clear();
      menuAudio.set(key, wav);
    }
    res.type("audio/wav").send(wav);
  } catch (e) {
    console.error("menu prompt could not be made:", e instanceof Error ? e.message : e);
    res.status(502).type("text/plain").send("could not make the prompt");
  }
});

/**
 * A text that came in (Plivo's "message URL" for the number). Filed under the person; STOP switches Do Not Disturb on.
 * Note: Plivo does not support receiving SMS on Indian numbers, so this works for numbers in other countries.
 */
app.post("/plivo/sms", async (req, res) => {
  if (!fromPlivo(req)) return void res.status(403).type("text/plain").send("bad signature");
  const body = req.body as Record<string, string>;
  const org = env("PLIVO_ORG_ID");
  const from = (body.From ?? "").replace(/[^\d+]/g, "");
  if (!org || !/^\+?\d{8,15}$/.test(from)) return void res.status(204).end();
  const text = String(body.Text ?? "");
  let leadId = "";
  try { leadId = await recordInboundSms(getDb(), org, from.startsWith("+") ? from : `+${from}`, text); } catch (e) { console.error("incoming text could not be saved:", e instanceof Error ? e.message : e); }
  res.status(204).end();
  if (leadId && !/^(stop|unsubscribe|cancel|end|quit|band|बंद)$/i.test(text.trim())) void autoReplyToText(org, leadId, text);
});

/**
 * With "answer incoming texts automatically" on (Settings), the AI answers from the knowledge base and keeps the conversation going
 * across multiple messages: it reads the recent thread with this person and continues from where it left off. The answer is queued like
 * any other text, so the calling hours, Do Not Disturb, KYC and credit rules all still apply. It only replies when the person last
 * messaged (never when the AI already has the last word), which stops two automated agents talking to each other.
 */
async function autoReplyToText(orgId: string, leadId: string, incoming: string) {
  try {
    const agentId = env("PLIVO_AGENT_USER_ID");
    if (!agentId) return;
    const user = await loadAuthUser(getDb(), orgId, agentId);
    if (!user?.permissions.includes("studio.use")) return;
    const cfg = await getAgentConfig(getDb(), user);
    const settings = await getPhoneConfigSms(orgId);
    if (!settings) return;
    // Only continue a conversation the person started: if the AI already has the last word, wait for them.
    const history = await withOrg(getDb(), orgId, async (tx) => tx.select({ id: smsMessages.id, direction: smsMessages.direction, body: smsMessages.body, status: smsMessages.status })
      .from(smsMessages).where(eq(smsMessages.leadId, leadId)).orderBy(asc(smsMessages.createdAt)).limit(50));
    const last = history[history.length - 1];
    if (last && last.direction === "outbound") return;
    // Recent thread for multi-turn context (exclude the message we just saved).
    const recent = history.slice(-8).filter((m) => m.direction === "inbound" || m.status === "sent");
    const thread = recent
      .map((m) => `${m.direction === "inbound" ? "Customer" : "AI"}: ${m.body}`)
      .join("\n");
    const query = hindiToEnglishKeywords(incoming);
    const found = query ? (await searchKnowledge(getDb(), user, query, 2)).map((r) => `${r.title}: ${relevantExcerpt(r.content, query)}`) : [];
    const system = `${cfg.systemPrompt}\n\nYou are continuing a TEXT MESSAGE conversation. Reply in the same language and script as the sender, in at most 300 characters, plain text only, no markdown. Use only the facts below; if they do not cover the question, say a colleague will get back to them.\n\nFacts:\n${found.join("\n") || "(none)"}\n\nRecent thread:\n${thread || "(none)"}`;
    let reply = "";
    for await (const t of llm(undefined, { model: cfg.model, openrouterModel: cfg.openrouterModel }).chat({ messages: [{ role: "system", content: system }, { role: "user", content: incoming.slice(0, 600) }], signal: AbortSignal.timeout(20_000) })) { reply += t; if (reply.length > 600) break; }
    reply = reply.replace(/\s+/g, " ").trim().slice(0, 320);
    if (reply) await queueSmsToLead(getDb(), user, { leadId, body: reply });
  } catch (e) { console.error("automatic text reply failed:", e instanceof Error ? e.message : e); }
}
const getPhoneConfigSms = async (orgId: string) => (await getSmsSettings(getDb(), orgId))?.autoReply ? true : null;

/** Plivo asks where to send a call we are handing to a person. */
app.post("/plivo/transfer", async (req, res) => {
  if (!fromPlivo(req)) return void res.status(403).type("text/plain").send("bad signature");
  // The organisation's own number (Settings), else the one set on the server. The address is signed by Plivo, so the org in it can be trusted.
  const org = z.string().uuid().safeParse(req.query.org);
  const own = org.success ? (await getPhoneConfig(getDb(), org.data).catch(() => null))?.handoffNumber : "";
  const to = own || env("PLIVO_HANDOFF_NUMBER");
  const lang = callLanguage.catch("en-hi").parse(req.query.lang);
  const leadQ = z.string().uuid().safeParse(req.query.lead);
  if (!to && org.success) void bookCallback(org.data, leadQ.success ? leadQ.data : undefined, "no handoff number is set");
  if (!to || !org.success) return void res.type("text/xml").send(plivoSpeakHangupXml(handoffUnavailable(lang)));
  const timeoutS = await getHandoffTimeoutSeconds(getDb(), org.data).catch(() => 30);
  const actionUrl = `${PUBLIC_URL}/plivo/handoff-result?${new URLSearchParams({ org: org.data, lang, ...(leadQ.success ? { lead: leadQ.data } : {}) })}`;
  res.type("text/xml").send(plivoDialXml(to, { timeoutS, actionUrl }));
});

/** Nobody could take the call: book a callback for the lead and e-mail the managers (when the mail server is set up). Never throws. */
async function bookCallback(orgId: string, leadId: string | undefined, why: string) {
  if (!leadId) return;
  try {
    const cb = await requestCallback(getDb(), orgId, leadId, why);
    const smtp = smtpFromEnv();
    if (!cb || !smtp || !cb.emails.length) return;
    const who = cb.leadName ? `${cb.leadName} (${cb.leadPhoneMasked})` : cb.leadPhoneMasked;
    for (const to of cb.emails) await sendEmail(smtp, { to, subject: `Callback needed: ${cb.leadName ?? cb.leadPhoneMasked}`, text: `${who} asked to speak to a person, but nobody could take the call (${why}).\n\nThey have been marked "callback requested". Please call them back.` }).catch((e) => console.error("callback e-mail failed:", e instanceof Error ? e.message : e));
  } catch (e) { console.error("callback could not be booked:", e instanceof Error ? e.message : e); }
}

function handoffUnavailable(language: "en" | "hi" | "en-hi") {
  if (language === "hi") return "माफ़ कीजिए, अभी मैं किसी सहयोगी से संपर्क नहीं कर पाया। कृपया कुछ देर बाद दोबारा कॉल करें।";
  if (language === "en-hi") return "Sorry, abhi main team se connect nahi kar paaya. Please thodi der baad dobara call kijiye.";
  return "Sorry, I couldn't reach a colleague right now. Please call again later.";
}

/** Plivo returns the call to this signed action URL when the colleague's phone stops ringing. */
app.post("/plivo/handoff-result", async (req, res) => {
  if (!fromPlivo(req)) return void res.status(403).type("text/plain").send("bad signature");
  const query = z.object({ org: z.string().uuid(), lang: callLanguage.default("en-hi"), lead: z.string().uuid().optional() }).safeParse(req.query);
  const body = z.object({ DialStatus: z.enum(["completed", "busy", "failed", "cancel", "timeout", "no-answer"]) }).safeParse(req.body);
  if (!query.success || !body.success) return void res.status(400).type("text/plain").send("bad request");
  if (body.data.DialStatus !== "completed") void bookCallback(query.data.org, query.data.lead, `the line was ${body.data.DialStatus}`);
  const text = body.data.DialStatus === "completed"
    ? query.data.lang === "hi" ? "हमारी टीम से बात करने के लिए धन्यवाद। नमस्ते।" : query.data.lang === "en-hi" ? "Team se baat karne ke liye thank you. Namaste." : "Thanks for speaking with our team. Goodbye."
    : handoffUnavailable(query.data.lang);
  res.type("text/xml").send(plivoSpeakHangupXml(text));
});

/** Plivo reports whether an answering machine picked up (Machine=true). A machine gets no AI conversation: hang up, and the campaign tries again later. */
app.post("/plivo/machine", async (req, res) => {
  if (!fromPlivo(req)) return void res.status(403).type("text/plain").send("bad signature");
  const body = req.body as Record<string, string>;
  const lead = z.string().uuid().safeParse(req.query.lead);
  res.status(204).end();
  if (String(body.Machine).toLowerCase() !== "true" || !lead.success) return;
  console.log(`[phone] answering machine on call ${body.CallUUID ?? "?"}: hanging up`);
  try {
    if (body.CallUUID && plivo) await plivo.hangup(body.CallUUID);
    await reportMachine(getDb(), lead.data);
  } catch (e) { console.error("answering machine hang-up failed:", e instanceof Error ? e.message : e); }
});

/** The recording an audio campaign plays. Plivo fetches it; the short-lived signed token in the address says which organisation and campaign it is for. */
app.get("/plivo/campaign-audio", async (req, res) => {
  const claims = TOKEN_KEY ? verifyVoiceToken(String(req.query.t ?? ""), TOKEN_KEY) : null;
  const ca = z.string().uuid().safeParse(req.query.ca);
  if (!claims || !ca.success) return void res.status(401).type("text/plain").send("unauthorized");
  try {
    const a = await getCampaignAudio(getDb(), claims.org, ca.data);
    if (!a) return void res.status(404).type("text/plain").send("no recording");
    res.set({ "content-type": a.mime, "content-length": String(a.data.length), "cache-control": "private, no-store" }).send(a.data);
  } catch (e) { console.error("campaign audio could not be read:", e instanceof Error ? e.message : e); res.status(502).type("text/plain").send("could not read the recording"); }
});

/** Plivo says an audio-campaign call has ended. It is saved as an answered call (so the campaign counts the person as reached and the minutes are charged) or as a missed one. */
app.post("/plivo/hangup", async (req, res) => {
  if (!fromPlivo(req)) return void res.status(403).type("text/plain").send("bad signature");
  res.status(204).end();
  try {
    const body = req.body as Record<string, string>;
    const claims = TOKEN_KEY ? verifyVoiceToken(String(req.query.t ?? ""), TOKEN_KEY) : null;
    const lead = z.string().uuid().safeParse(req.query.lead);
    if (!claims || !lead.success || !body.CallUUID) return;
    const user = await loadAuthUser(getDb(), claims.org, claims.sub);
    if (!user?.permissions.includes("calls.place")) return;
    const seconds = Math.max(0, Math.round(Number(body.BillDuration ?? body.Duration ?? 0) || 0));
    await saveAiCall(getDb(), user, {
      providerCallUuid: body.CallUUID, direction: "outbound", source: "ai_outbound", startedAt: new Date(Date.now() - seconds * 1000), durationS: seconds,
      segments: seconds > 0 ? [{ speaker: "ai", startMs: 0, endMs: seconds * 1000, text: "A recorded message was played." }] : [], language: "en", leadId: lead.data, answered: seconds > 0,
    });
  } catch (e) { console.error("audio call could not be saved:", e instanceof Error ? e.message : e); }
});

/**
 * Places an AI call to a lead. The caller proves who they are with a signed voice token (the website makes one); the same Do Not Disturb,
 * consent and calling-hours check as everywhere else runs BEFORE the phone is dialled.
 */
app.post("/plivo/outbound", express.json({ limit: "4kb" }), async (req, res) => {
  if (!phoneReady()) return void res.status(503).json({ error: "phone_not_configured" });
  const claims = verifyVoiceToken(/^Bearer (\S+)$/.exec(req.header("authorization") ?? "")?.[1] ?? "", TOKEN_KEY!);
  const b = z.object({ leadId: z.string().uuid(), language: callLanguage.default("en-hi"), callerId: z.string().regex(/^\+[1-9]\d{4,14}$/).optional(), opening: z.string().trim().max(300).optional(), detectMachines: z.boolean().optional(), campaignAudio: z.string().uuid().optional() }).safeParse(req.body);
  if (!claims || !b.success) return void res.status(claims ? 400 : 401).json({ error: claims ? "invalid_request" : "unauthenticated" });
  try {
    const user = await loadAuthUser(getDb(), claims.org, claims.sub);
    if (!user?.permissions.includes("calls.place")) return void res.status(403).json({ error: "forbidden" });
    if (b.data.callerId && !(await isCampaignCallerId(getDb(), claims.org, b.data.callerId))) return void res.status(403).json({ error: "caller_id_not_assigned" });
    const callerId = b.data.callerId ?? env("PLIVO_NUMBER");
    if (!callerId) return void res.status(503).json({ error: "phone_not_configured" });
    const check = await checkOutboundCall(getDb(), user, b.data.leadId);
    if (!check.allowed) return void res.status(409).json({ error: "blocked", reason: check.reason, message: CALL_BLOCK_MESSAGES[check.reason] });
    const to = await getLeadPhone(getDb(), user, b.data.leadId);
    if (!to) return void res.status(404).json({ error: "unknown_lead" });
    const t = signVoiceToken({ sub: claims.sub, org: claims.org, voice: claims.voice, aiModel: claims.aiModel, openrouterModel: claims.openrouterModel, agentProfileId: claims.agentProfileId }, TOKEN_KEY!, 600); // 10 minutes to ring and be answered
    const { callUuid } = await plivo!.makeCall({ from: callerId, to, answerUrl: `${PUBLIC_URL}/plivo/answer?${new URLSearchParams({ t, lead: b.data.leadId, lang: b.data.language, ...(b.data.opening ? { op: b.data.opening } : {}), ...(b.data.campaignAudio ? { ca: b.data.campaignAudio } : {}) })}`,
      ...(b.data.campaignAudio ? { hangupUrl: `${PUBLIC_URL}/plivo/hangup?${new URLSearchParams({ t, lead: b.data.leadId })}` } : {}),
      ...(b.data.detectMachines ? { machineUrl: `${PUBLIC_URL}/plivo/machine?${new URLSearchParams({ lead: b.data.leadId })}` } : {}),
    });
    res.status(202).json({ callUuid });
  } catch (e) {
    console.error("outbound call failed:", e instanceof Error ? e.message : e);
    res.status(502).json({ error: "carrier_error" });
  }
});

/** The audio of one phone call. */
function handlePlivo(ws: WebSocket, claims: VoiceTokenClaims, q: URLSearchParams) {
  const tag = `phone ${claims.sub.slice(0, 6)}`;
  let convo: Conversation | null = null, record: SessionRecord | null = null;
  let live: LiveCall | null = null;
  let streamId = "", callUuid = q.get("call") ?? "", started = false, transferring = false;
  const upsample = new MulawTo16k();
  const sendWs = (m: string) => { if (ws.readyState === 1) ws.send(m); };
  const limit = setTimeout(() => ws.close(4001, "call time limit"), MAX_CALL_MS);

  /** Said the hand-over line, then wait for it to finish playing before the call is moved to a person. */
  let waitingToTransfer = false, transferTimer: ReturnType<typeof setTimeout> | undefined;
  const transfer = () => {
    if (transferring || !plivo || !callUuid || !PUBLIC_URL) return;
    transferring = true;
    const lang = callLanguage.catch("en-hi").parse(q.get("language"));
    const transferQuery = new URLSearchParams({ org: claims.org, lang, ...(record?.leadId ? { lead: record.leadId } : {}) });
    plivo.transferCall({ callUuid, legUrl: `${PUBLIC_URL}/plivo/transfer?${transferQuery}` }).then(() => console.log(`[${tag}] call handed to a person`), (e) => console.error(`[${tag}] hand-over failed:`, e instanceof Error ? e.message : e));
  };
  const onEvent = (e: ServerEvent) => {
    if (e.type === "clear" && streamId) sendWs(plivoClearAudio(streamId));            // the caller interrupted: drop what is queued
    else if (e.type === "handoff") { waitingToTransfer = true; transferTimer = setTimeout(transfer, 12_000); } // at most 12 s for the line to be said
    else if (e.type === "state" && e.state === "listening" && waitingToTransfer) { clearTimeout(transferTimer); setTimeout(transfer, 500); }
    else if (e.type === "error") console.log(`[${tag}] error: ${e.message}`);
  };

  ws.on("message", async (data: RawData) => {
    const m = parsePlivoStreamMessage(data.toString());
    if (!m) return;
    if (m.type === "media") { const pcm = upsample.convert(m.audio); convo?.pushAudio(pcm); tapCaller(live, pcm); return; }
    if (m.type === "stop") return void ws.close(1000);
    if (m.type !== "start" || started) return;
    started = true; streamId = m.streamId; callUuid = m.callId || callUuid;
    const lead = q.get("lead") ?? undefined, from = normalizePhone(q.get("from") ?? "");
    try {
      const user = env("DATABASE_URL") ? await loadAuthUser(getDb(), claims.org, claims.sub).catch(() => null) : null;
      // An incoming call is filed under the lead with the caller's number, when there is one.
      const leadId = lead ?? (user && from ? await findLeadIdByPhone(getDb(), user, from).catch(() => null) ?? undefined : undefined);
      const built = await buildSession(claims, { voice: claims.voice ?? "pocket:alba", language: callLanguage.catch("en-hi").parse(q.get("language")), greeting: true, listen: "anyone", leadId: lead, opening: q.get("op")?.slice(0, 300) || undefined },
        tapIo(() => live, { send: onEvent, sendAudio: (chunk) => sendWs(plivoPlayAudio(chunk)) }), { phone: true, direction: q.get("direction") === "outbound" ? "outbound" : "inbound", callId: callUuid || undefined });
      convo = built.convo; record = built.record && leadId ? { ...built.record, leadId } : built.record;
      live = registerLive(record, convo);
      sessions.add(convo);
      await convo.start();
      console.log(`[${tag}] call started (${q.get("direction")}); ${sessions.size} active`);
    } catch (e) {
      console.log(`[${tag}] call not started: ${e instanceof SessionRefused ? e.event.type : e instanceof Error ? e.message : e}`);
      ws.close(e instanceof SessionRefused ? e.code : 4003, "could not start");
    }
  });
  ws.on("close", () => {
    clearTimeout(limit); clearTimeout(transferTimer);
    unregisterLive(live);
    if (convo) endSession(convo, record, tag);
  });
  ws.on("error", () => ws.close());
}

if (!TOKEN_KEY) console.warn("VOICE_TOKEN_SECRET (or SESSION_SECRET) is not set: every stream will be refused.");
/**
 * AskG1 keeps a saved copy of the start of the instruction it last read, and a request with an instruction it has not read
 * recently waits 6 to 13 seconds. So at start-up and every few minutes this sends a one-word request with the standard
 * instruction (for a woman's and a man's voice), and the first caller after a quiet spell does not pay for it.
 * ASKG1_KEEPWARM=off turns it off. Organisations with their own instruction are not covered.
 */
function keepWarm(): void {
  const apiKey = env("ASKG1_API_KEY"), baseUrl = env("ASKG1_BASE_URL");
  if (!apiKey || !baseUrl || env("ASKG1_KEEPWARM") === "off") return;
  const main = createAskG1({ apiKey, baseUrl, model: env("ASKG1_MODEL"), maxTokens: 1, responseTimeoutMs: 40_000 });
  const ping = async () => {
    for (const [language, gender] of [["en", "female"], ["en", "male"], ["hi", "female"], ["hi", "male"], ["en-hi", "female"], ["en-hi", "male"]] as const) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 40_000);
      try { for await (const _ of main.chat({ messages: [{ role: "system", content: systemPromptFor(language) + speakerNote(gender) + sessionLanguageRule(language) }, { role: "user", content: "Hello" }], signal: ac.signal })) break; } catch { /* only a head start */ }
      clearTimeout(timer);
    }
  };
  void ping();
  setInterval(() => void ping(), 4 * 60_000).unref();
}

/**
 * At start-up, sends AskG1 one tiny request and logs the real outcome (status, body, error.cause), so a wrong URL/port, a down VPN
 * or a bad key is named in the log instead of showing up later as "fetch failed" and a Llama answer on every call.
 */
async function checkAskG1(): Promise<void> {
  const apiKey = env("ASKG1_API_KEY"), baseUrl = env("ASKG1_BASE_URL");
  if (!apiKey || !baseUrl) { console.warn("AskG1 health check: ASKG1_API_KEY / ASKG1_BASE_URL not set, so only the backup model will answer."); return; }
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    for await (const _ of createAskG1({ apiKey, baseUrl, model: env("ASKG1_MODEL"), maxTokens: 1, responseTimeoutMs: 8000 }).chat({ messages: [{ role: "user", content: "Hello" }], signal: ac.signal })) break;
    console.log(`AskG1 health check OK (${baseUrl}, first token in ${Date.now() - t0} ms)`);
  } catch (e) {
    console.error(`AskG1 health check FAILED: ${e instanceof Error ? e.message : String(e)}. Every call will be answered by the local Llama backup until this is fixed. Check ASKG1_BASE_URL (host AND port), that the company VPN is connected (tailscale status), and ASKG1_API_KEY.`);
  } finally { clearTimeout(timer); }
}

// Provider keys saved in the website (Platform > Provider keys) override this service's env file; refreshed every minute.
if (env("DATABASE_URL")) startPlatformSecrets(getDb(), { log: (l) => console.log(l) });
server.listen(PORT, () => { console.log(`voice service listening on :${PORT}`); void checkAskG1(); keepWarm(); });
