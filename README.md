<p align="center">
  <img src="web/public/favicon.svg" alt="Vaak icon" width="64" height="64">
</p>

<h1 align="center">Vaak</h1>
<p align="center"><strong>Think naturally. Speak clearly.</strong></p>
<p align="center"><a href="https://vaak.up.railway.app"><strong>Open the live demo</strong></a></p>

Vaak is a voice-first mock interview and viva trainer for students at Tier-2 and Tier-3 colleges in India. It was built for Build for Bharat Round 2, Inclusive Education.

Choose DSA or DBMS, select Hindi, Tamil, or Telugu as your comfort language, and answer a technical question in the mix of languages you naturally speak. Vaak suggests an interview-English reframe and gives you a chance to say it aloud before comparing both attempts.

## Try an interview online

1. Choose a track and comfort language. Vaak runs completely hands-free with browser-side RNNoise noise suppression, Silero VAD v5 neural speech detection, and Sarvam real-time streaming transcription in Cloud Mode.
2. Start an interview and answer in your own words. For a mic-free demo, open **Try a Sample** and pick one of the three clips for your selected language.
3. Review the English reframe and coaching, then repeat the answer. Use the text input if speech recognition or a microphone is unavailable.
4. Check technical accuracy, words per minute, filler count, and code-switch percentage. The scorecard includes replays when audio was captured or a sample was used.

## Run with Docker

```bash
docker compose up --build
```

Open [Vaak on port 3000](http://localhost:3000). In GitHub Codespaces, open forwarded port **3000**. No `.env` file, account, or API key is required.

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

## Deployment

GitHub Actions runs backend tests and a zero-key Docker boot check on pull requests and pushes to `main`. Once checks pass on `main`, it deploys the private FastAPI service and public Nginx web service to Railway, then verifies that the live API reports Sarvam Cloud Mode.

The workflow authenticates with the GitHub Actions repository secret `RAILWAY_TOKEN`, scoped to the Vaak production environment. `SARVAM_API_KEY` is configured on Railway's API service.

### Verification

```bash
(cd api && pytest -q)
(cd web && npm run build)
env -u SARVAM_API_KEY docker compose --env-file /dev/null up --build -d
curl --fail http://localhost:3000/api/health
```

## Repository contents

Keep application source, tests, track rubrics, the npm lockfile, Docker configuration, and the nine demo WAVs in Git. Keep credentials, local dependencies, build output, workspace tooling, and generated launch videos local. Use `.env.example` as the shareable configuration template.
