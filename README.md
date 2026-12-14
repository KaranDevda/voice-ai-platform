# Bizfy Voice AI

A multi-tenant platform for AI voice agents, call tracking and voice studio tooling. AskG1 is the only reasoning model. Speech-to-text, the voices and the cloned staff voices run on open-source tools on your own machine (Whisper, Pocket TTS, Kokoro, OpenVoice). Deepgram and ElevenLabs adapters exist but are not used. A carrier (Plivo or Exotel) will provide telephony.

## Status

| Phase | Scope | State |
|---|---|---|
| 0–1 | Monorepo, schema, RBAC, login with 2FA, voice profiles and consent | Done |
| Studio | 18-page web app: Studio, Clone, Transcribe, Agent Console, Library, Projects, Logs, Knowledge, Leads, Calls, Dialer, Reports, Voices, Team, Audit, Settings | Done, runs locally |
| 2 | Live conversation loop (streaming STT → AskG1 → TTS with barge-in) in English and Hindi, tested in the browser | Built |
| 3 | Agent phone app and web dialer | Built |
| 4 | Post-call automation (worker, summary, sentiment) | Built |
| 5 | S3 recordings, security headers, rate limits | Built |
| 6 | Messaging and CRM: WhatsApp (Meta Cloud API) and SMS follow-up, HubSpot / Salesforce / Zoho / Dynamics sync | Built |
| 7 | Payments: Razorpay, Paystack, PayPal, Cashfree top-ups and refunds | Built |
| 8 | Voice SOP v2 evaluation (voices, speed, 20 concurrent calls) | Measured; see "Voice benchmark" |

Details of the live pipeline, its speed and its settings are in [docs/VOICE_PIPELINE.md](docs/VOICE_PIPELINE.md).

## What is in the app (as of 12 Dec 2026)

- **AI calls:** live English, Hindi and Hinglish conversations, answers grounded in the company knowledge base. With no knowledge base on a call, the AI never quotes a price; it says the team will confirm.
- **Booking:** the AI books a callback or demo (name, day, time, one question at a time, India time, Hindi and Hinglish times understood). Bookings are saved, the lead is marked callback requested, admins and managers are e-mailed, and they show on Call logs.
- **Google Calendar:** an admin connects the calendar in Settings. The AI then offers only free times inside working hours, adds each booking as an event (inviting the caller by e-mail when known), removes the event if the caller changes their mind, and can text a reminder before the callback. Setup: [docs/CALENDAR.md](docs/CALENDAR.md).
- **Follow-up:** an automatic WhatsApp, SMS or e-mail written from each call (off by default, safe-text checks, 24 h limit, Settings switch), plus text sequences and call-back by outcome. A saved payment link can be added to a lead's text with one click. A low-credit e-mail goes to the admins once when the balance falls under the limit set in Settings.
- **Leads and contacts:** type contacts or upload a CSV (column guide, sample file, preview, tag chips), filters by last call outcome, CRM sync with HubSpot, Salesforce, Zoho and Dynamics.
- **Exports:** calls, contacts, billing and SMS as CSV, also on a schedule. The calls export is newest first, with ISO `started_at`, an India-time `started_at_ist` column, clean phone numbers and the agent e-mail; spreadsheet formulas are neutralised.
- **Telephony tools:** SIP address and trunk monitoring with admin alerts, web dialer, agent mobile app.
- **Platform:** multi-tenant with row-level security, 2FA, audit log, per-person interface language, billing with several gateways, forms that name the missing required fields.
- **Studio and avatars:** voice cloning with consent, text to speech, transcription, and talking avatars from a photo or short video (GPU server required).

## Voice benchmark (SOP v2, Colab T4, 3-4 Dec 2026)

| Voice | First audio | Verdict |
|---|---|---|
| Maya 2 (streaming) | 0.12-0.15 s single call; 20 simultaneous calls: median 0.34 s, p95 0.50 s | Meets the SOP first-audio limit (median 1.0 s, p95 1.5 s) |
| VoxCPM2 | 0.7-1.2 s | Studio use |
| IndicF5 | High-quality Hindi cloning | Studio use |
| Chatterbox, Qwen3-TTS | Voice cloning | Studio use |


## How a call works

```mermaid
flowchart LR
  C[Caller: browser, phone or SIP] -->|audio stream| V[Voice service]
  V --> S[Speech-to-text<br/>Whisper]
  S --> R{Booking, goodbye<br/>or greeting?}
  R -->|yes| F[Scripted reply]
  R -->|no| K[Company knowledge search<br/>pgvector or keywords]
  K --> A[AskG1 answers<br/>from the knowledge]
  A --> T[Text-to-speech<br/>cloned voice]
  F --> T
  T -->|streamed audio, barge-in| C
  V --> W[Worker: transcript, summary,<br/>sentiment, follow-up]
  W --> D[(PostgreSQL<br/>row-level security)]
```

Short fixed replies (greetings, bookings, goodbyes) skip the model, so they start in about a second. Everything else is answered only from the organisation's own knowledge base.

## Take a tour (about 5 minutes)

After the quick start below, sign in with a demo account from [docs/RUNNING.md](docs/RUNNING.md) and open:

| Page | What to try |
|---|---|
| `/knowledge` | Add a pricing note, then ask about it on a call |
| `/agent-console` | Talk to the AI in English or Hindi; book a callback by saying your name, a day and a time |
| `/calls` | See the call, its transcript and summary, and the booking it made |
| `/reports/export` | Download the calls CSV (newest first, with an India-time column) |
| `/agent-templates` | Start from a ready-made agent: sales closer, support, appointment setter, reminder |
| `/settings` | Switch on the automatic WhatsApp / SMS follow-up |

## Live conversation (English and Hindi)

| Step | English | Hindi and Hinglish |
|---|---|---|
| Listening | Whisper small.en (local, port 8770) | Whisper large-v3-turbo (local, port 8767, accurate setting) |
| Answer | AskG1, with the company knowledge base | AskG1, with the company knowledge base |
| Voice | Pocket TTS clone of the person | Kokoro Hindi voice, converted to the person's voice by OpenVoice |
| Instant reply | A short saved acknowledgement ("Sure.", "जी।") plays while AskG1 works | same |

- **Typical speed** (this MacBook Air M4, AskG1 warm): English real answer about 1.6 s, Hindi about 5 s.
- **Resilient to a slow model:** after 6 s a "one moment" line plays, the request is retried once at 12 s, and after 30 s the caller is asked to repeat. A slow model never causes a hand-over to a person.
- **Saved answers:** a repeated question with the same company knowledge is answered from memory, in the saved voice audio, without asking AskG1 again (cleared when the voice service restarts).
- **Optional Chatterbox voice:** `scripts/chatterbox-mlx-server.py` makes Studio Hindi directly from the speaker's saved recording on Apple silicon. Live Hindi in the person's own voice needs the GPU-backed `scripts/chatterbox-server.py`.
- **Warm-up:** The first request after a restart loads the long prompt. After a restart or a prompt edit run `pnpm --filter @voiceai/voice warm -- --voices "profile:<id>,profile:<id>"`.

## Stack

- **Web:** Next.js 15 (App Router), Tailwind v4
- **Data:** PostgreSQL 16 with Drizzle ORM, pgvector and row-level security (tenant isolation through `app.org_id`)
- **Voice service:** Express + ws, with Whisper (whisper.cpp), Pocket TTS, Kokoro and OpenVoice running locally
- **Queue:** Redis + BullMQ (post-call worker)
- **Tooling:** pnpm and Turborepo monorepo, TypeScript, vitest, GitHub Actions with Semgrep and dependency audit

## Layout

```
apps/
  web/            Next.js app: frontend and API routes
  voice/          Live call service: speech-to-text, AskG1, voices, barge-in
  worker/         Post-call jobs (summary, sentiment)
  agent-android/  Mobile agent app
packages/
  auth/           authorize(), permissions, roles, passwords, TOTP, secret box
  db/             Drizzle schema, migrations, queries, demo seed
  providers/      AskG1, Whisper, Pocket TTS adapters (Deepgram and ElevenLabs optional) and the stock voice list
  shared/         Domain types, phone masking, text and transcript helpers
  ui/             Shared UI
infra/terraform/  AWS staging
docs/             Running guide and ADRs
```

## Quick start

Needs Node, pnpm and a local Postgres 16.

```bash
pnpm install
pnpm dev:db                          # DESTRUCTIVE: recreates the local voiceai_dev database and loads demo data
pnpm dev:stack                       # local speech servers and the voice service (port 4001); keeps them running
pnpm --filter @voiceai/web dev       # http://localhost:3000 (Turbopack)
```

Create `apps/web/.env.local` with your database URL, session secrets and provider keys. The variables, demo logins and 2FA code command are in [docs/RUNNING.md](docs/RUNNING.md). Never commit `.env.local` files.

## Access control

Roles are Super Admin, Org Admin, Manager, Agent, QA Auditor and Viewer. Permissions are scoped strings (`all`, `team`, `own`, `aggregate`), and data outside a user's scope looks the same as missing data. Org Admins and Managers can use Studio. QA Auditors see masked phone numbers. Role bundles live in [packages/auth/src/roles.ts](packages/auth/src/roles.ts).

## Checks

```bash
pnpm typecheck
pnpm test
```

Run one package, or exercise the live call path end to end:

```bash
pnpm --filter @voiceai/voice test          # voice service: 169 tests (booking, goodbyes, knowledge, pipeline, barge-in)
pnpm --filter @voiceai/db test             # database: CSV export, queries, access rules
pnpm --filter @voiceai/voice exec tsx src/conversation-test.ts   # scripted English, Hindi and Hinglish phone calls through the real service
pnpm --filter @voiceai/voice phone-sim     # simulated carrier call: webhooks, transfer, hang-up
pnpm --filter @voiceai/voice load-test     # many simultaneous calls, first-audio timings
pnpm --filter @voiceai/voice hindi-check   # Hindi speech and answer check
```

What the tests cover: booking dates and times in English, Hindi and Hinglish; one short goodbye per call; answers only from company knowledge (no invented prices); interruption handling; CSV exports (ISO dates, India time, clean phone numbers, formula-safe cells); and tenant isolation.

Database integration tests are skipped unless `TEST_DATABASE_URL` and `TEST_APP_DATABASE_URL` are set; CI sets them. The local database has no pgvector, so the knowledge base searches by keyword there. CI tests the real vector column.
