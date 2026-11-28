# Project workflow

Start each agent task with [AGENTS.md](../AGENTS.md) and one scoped issue. Use a branch for each phase, link the issue in the PR, and record verification evidence before merging. Start the next phase after the current gate passes. Use the PR template to make handoffs readable by a new contributor or agent.

| Phase | Gate | Status |
| --- | --- | --- |
| 1. Zero-key backend | pytest and live zero-key health and turn requests | Passed at `7b77e4d` |
| 2. Sarvam Cloud Mode | Live curl with a real Hinglish or Tanglish WAV in under 2 seconds | Passed live gate (STT + 105B coach + TTS verified; ~2.3s cold-start end-to-end WAV turn, 12 unit + 2 live tests passing). |
| 3. Voice frontend | Full voice loop in the HTTPS Codespaces preview on port 3000 | Pending |
| 4. Docker and clean clone | Zero-key boot in under 15 seconds and a two-question incognito session, followed by a BYOK check | Pending |
| 5. Deployment and demo | Live HTTPS microphone access and a demo of at most 3 minutes | Pending |

GitHub Actions runs the backend tests without an API key on Python 3.11. Record live Sarvam verification in the phase PR. Store `SARVAM_API_KEY` as a Codespaces secret or in a local ignored `.env`.
