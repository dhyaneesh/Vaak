<p align="center">
  <img src="web/public/favicon.svg" alt="Vaak icon" width="64" height="64">
</p>

<h1 align="center">Vaak</h1>
<p align="center"><strong>Think naturally. Speak clearly.</strong></p>

Vaak is a voice-first mock interview and viva trainer for students at Tier-2 and Tier-3 colleges in India. It was built for Build for Bharat Round 2, Inclusive Education.

Choose DSA or DBMS, select Hindi, Tamil, or Telugu as your comfort language, and answer a technical question in the mix of languages you naturally speak. Vaak suggests an interview-English reframe and gives you a chance to say it aloud before comparing both attempts.

## Run with Docker

From a fresh clone, run:

```bash
docker compose up --build
```

Open [Vaak on port 3000](http://localhost:3000). In GitHub Codespaces, open forwarded port **3000**. No `.env` file, account, or API key is required.

## Try an interview

1. Choose a track, comfort language, and microphone mode. Hands-free mode listens for speech. Hold-to-speak gives you manual control.
2. Start an interview and answer in your own words. For a mic-free demo, open the bundled samples in setup and pick a Hinglish or Tanglish answer.
3. Review the English reframe and coaching, then repeat the answer. Use the text input if speech recognition or a microphone is unavailable.
4. Check technical accuracy, words per minute, filler count, and code-switch percentage. The scorecard includes replays when audio was captured or a sample was used.

## Design

Vaak is designed as a personal voice instrument. The segmented Vaak Signal keeps speech at the center of the recording view. Warm graphite surfaces, brushed brass controls, and fine borders frame the question and transcript. LED-inspired indicators pair color with a text label, and monospace readouts make timing and scores easy to scan.

Setup, recording, coaching, and comparison each give the learner one task to focus on. The first take captures how they naturally explain the concept. The English repeat gives them a second take to hear and compare.

## Local and cloud modes

**Local Zero-Key** uses browser speech recognition or the bundled sample transcripts, with deterministic scoring from the DSA and DBMS rubrics. For spoken feedback, the API tries Edge TTS first and the browser can provide speech synthesis if the service is unavailable.

**Cloud: Sarvam** uses Sarvam for supported transcription, evaluation, and speech synthesis. Set `SARVAM_API_KEY` in your shell before starting Compose. API clients can override it per request with the `X-Sarvam-Key` header. Session state and audio replays stay in browser memory.

## Develop locally

Use Python 3.11 and Node.js 22. In one terminal:

```bash
python3.11 -m venv .venv
source .venv/bin/activate
cd api
python -m pip install -r requirements-dev.txt
python -m uvicorn main:app --host 0.0.0.0 --port 8000
```

In a second terminal:

```bash
cd web
npm ci
npm run dev
```

Vite and the production Nginx container both proxy relative `/api/` requests to FastAPI. The browser only needs the web origin.

### Verification

```bash
(cd api && pytest -q)
(cd web && npm run build)
env -u SARVAM_API_KEY docker compose --env-file /dev/null up --build -d
curl --fail http://localhost:3000/api/health
```

## Repository contents

Keep application source, tests, track rubrics, the npm lockfile, Docker configuration, and the three demo WAVs in Git. Keep credentials, local dependencies, build output, workspace tooling, and generated launch videos local. Use `.env.example` as the shareable configuration template.
