"""Opt-in cloud checks. Set SARVAM_LIVE_TESTS=1 and SARVAM_API_KEY to run."""

import asyncio
import base64
import json
import os
from pathlib import Path

import httpx
import pytest

from providers import sarvam


@pytest.fixture
def sarvam_key():
    if os.getenv("SARVAM_LIVE_TESTS") != "1":
        pytest.skip("Set SARVAM_LIVE_TESTS=1 to make live Sarvam calls.")
    key = os.getenv("SARVAM_API_KEY")
    if not key:
        pytest.fail("Set SARVAM_API_KEY to run live Sarvam tests.", pytrace=False)
    return key


@pytest.fixture
def hash_map_question():
    track_path = Path(__file__).resolve().parents[1] / "tracks" / "dsa.json"
    return next(
        question for question in json.loads(track_path.read_text(encoding="utf-8"))
        if question["id"] == "hash-map"
    )


async def live_call(operation, request):
    try:
        return await request
    except httpx.HTTPStatusError as exc:
        pytest.fail(f"{operation} returned HTTP {exc.response.status_code}.", pytrace=False)
    except httpx.RequestError as exc:
        pytest.fail(f"{operation} request failed ({type(exc).__name__}).", pytrace=False)


def test_live_speech_to_text(sarvam_key, hash_map_question):
    async def transcribe():
        async with sarvam.client(sarvam_key) as client:
            response = await live_call("Speech fixture synthesis", client.post(
                "/text-to-speech",
                json={
                    "text": "Hash map में hash function key को bucket से जोड़ता है।",
                    "language_code": "hi-IN",
                    "model": "bulbul:v4-flash",
                    "speaker": "shubh_enhi_ads",
                    "output_audio_codec": "wav",
                },
            ))
            wav = base64.b64decode(response.json()["audios"][0], validate=True)
            return await live_call("Speech-to-text", sarvam.transcribe(
                client, wav, hash_map_question["keyterms"],
            ))

    transcript = asyncio.run(transcribe()).transcript
    print(f"Transcript: {transcript}")
    assert len(transcript.split()) >= 3
    assert "hash" in transcript.casefold()
    assert "bucket" in transcript.casefold()


def test_live_chat_coaching(sarvam_key, hash_map_question):
    async def coach():
        async with sarvam.client(sarvam_key) as client:
            return await live_call("Chat coaching", sarvam.coach(
                client,
                "Hash map में hash function picks a bucket. Collisions use chaining.",
                hash_map_question,
                repeat=False,
            ))

    coaching = asyncio.run(coach())
    print(f"Accuracy: {coaching.accuracy}/10")
    print(f"Reframe: {coaching.reframe}")
    print(f"Follow-up: {coaching.follow_up}")
    assert 0 <= coaching.accuracy <= 10
    assert "hash" in coaching.reframe.casefold()
    assert coaching.follow_up.strip()
    assert 1 <= len(coaching.spoken_reply.split()) <= 40
