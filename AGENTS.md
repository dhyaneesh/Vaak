# AGENTS.md — Voice-First Code-Switched Interview Trainer

## Mission & Hard Constraints
Build a working voice-first mock interview and viva trainer for Tier-2/3 Indian college students (Build for Bharat Round 2 — Inclusive Education).
- **One end-to-end flow only:** Setup -> AI Question -> Code-Switched Answer -> English Reframe + Coaching -> Vocal Repeat -> Scorecard.
- **Zero-Key Boot Contract:** `docker compose up --build` with NO `.env` file and NO secret keys MUST start cleanly and run the entire flow end-to-end using Zero-Key Local Mode. Never crash on missing environment variables.
- **No database, no auth, no login wall:** Keep session state and audio replays in browser memory (`Blob` URLs).
- **Single origin networking:** Frontend MUST call relative `/api/*` paths only. Never hardcode `http://localhost:8000` in client code (breaks GitHub Codespaces HTTPS proxy). Both Vite and Nginx must proxy `/api` to port 8000.

## Repository Layout
- `docker-compose.yml`: Two services only (`api` on internal `:8000`, `web` Nginx on `3000:80` depending on `api` healthcheck).
- `api/`: FastAPI (Python 3.11), `providers/router.py`, `providers/sarvam.py`, `providers/local_fallback.py`, `tracks/dsa.json`, `tracks/dbms.json`.
- `web/`: Vite + React + TypeScript + Tailwind, `nginx.conf`, `public/samples/` (3 bundled Hinglish/Tanglish WAV clips for 1-click mic-free testing).
- Nginx must set `client_max_body_size 10m;` and `proxy_read_timeout 60s;`.

## Verified External API Contract (Sarvam AI — Cloud Mode)
Trigger Cloud Mode when `SARVAM_API_KEY` env var OR `X-Sarvam-Key` request header is non-empty. The header overrides the environment variable. Otherwise auto-route to `local_fallback.py`.
- **Base URL:** `https://api.sarvam.ai`
- **Auth Header:** `api-subscription-key: <key>` (or `Authorization: Bearer <key>`)
- **STT:** `POST /speech-to-text`
  - `model`: `"saaras:v4"` (do NOT use legacy `saaras:v3` or `saarika`)
  - `mode`: `"codemix"`
  - `keyterms`: pass track-specific CS terms (max 50, e.g., `["HashMap", "O(1)", "ACID", "B-tree", "deadlock"]`)
  - Enforce <= 30s audio clip length on REST endpoint.
- **LLM Evaluator:** `POST /v1/chat/completions`
  - `model`: `"sarvam-105b-conversations"` (reasoning off by default; do NOT use deprecated `sarvam-m` or `sarvam-30b`)
  - Use `response_format: { "type": "json_object" }` or JSON Schema; `max_tokens: 260`; `temperature: 0.4`.
  - Cap `spoken_reply` at 40 words max.
- **TTS:** `POST /text-to-speech` (or `/text-to-speech/stream`)
  - `model`: `"bulbul:v4-flash"`
  - `speaker`: use valid v4 persona IDs (`"simran_en_customer"` or `"shubh_enhi_ads"`). NEVER use v3 speaker names like `"shubh"` (returns HTTP 400).
  - `target_language_code`: `"en-IN"`

## Zero-Key Local Mode Contract
When no API key is present:
- **STT:** Accept client browser Web Speech API (`en-IN`) transcript text OR server-side mock transcription for the 3 bundled sample WAV clips so evaluators without microphones can run the full loop.
- **Evaluator:** Deterministic Python rubric matcher against `tracks/{track}.json` returning the exact same JSON schema as Cloud Mode (accuracy 0-10, code-switched token list, filler word counts for `um/uh/like/basically/actually`, WPM, 2-sentence interview-English reframe, follow-up question).
- **TTS:** `edge-tts` (`en-IN-NeerjaNeural`) returning base64 MP3; if outbound network is blocked, return `audio_base64: null` so frontend falls back to `window.speechSynthesis`.

## Required Voice UX & Failure Handlers
1. **Setup:** Track (`DSA`, `DBMS`), Comfort Language (`Hindi`, `Tamil`, `Telugu`), Mic Mode (`Hands-Free VAD`, `Hold-to-Speak`), optional BYOK gear modal (`X-Sarvam-Key` in memory only).
2. **State Machine:** `IDLE -> ASKING -> BUFFER_3S -> LISTENING -> THINKING -> COACHING -> REPEAT_LISTEN -> SCORECARD`.
3. **Barge-In:** Starting speech or pressing mic during `ASKING`/`COACHING` immediately pauses `<audio>` / cancels `speechSynthesis` and transitions to `LISTENING`.
4. **Hostel Noise Fallback:** Web Audio `AnalyserNode` monitors RMS floor; if noise stays above threshold for 3s or triggers 2 false VAD starts, auto-switch to `Hold-to-Speak` and alert the user verbally.
5. **5s Freeze Nudge:** If 5s of silence passes after mic opens, nudge verbally to answer in their comfort language instead of cutting off.
6. **Low-Confidence Retry:** If STT confidence < 0.65 or transcript < 3 words, return `action: "clarify"` and ask to repeat without penalizing score.
7. **Scorecard:** Technical Accuracy (0-10), Fluency/WPM, Filler Count, Code-Switch %, and side-by-side audio players (Original Mixed Answer vs. Repeated English Answer).

## Verification Commands (Run Before Finishing Any Task)
- Backend unit tests: `cd api && pytest -q`
- Frontend build check: `cd web && npm run build`
- Clean zero-key Docker check: `env -u SARVAM_API_KEY docker compose up --build -d && sleep 5 && curl -sf http://localhost:3000/api/health`
- Never commit `.env` or API keys. Run `git status` and `git diff --cached` before committing.

## Strict Prohibitions
- Do NOT add Postgres, Redis, LiveKit, Pipecat, or local Whisper/Ollama weights.
- Do NOT add user login, signup, or OAuth screens.
- Do NOT silently swallow API errors; log status code and degrade gracefully to local fallback with a visible UI badge (`Cloud: Sarvam` vs `Local Zero-Key`).
