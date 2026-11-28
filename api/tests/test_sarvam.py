import io
import json
import wave

import httpx
import pytest
from fastapi.testclient import TestClient

from main import app
from providers import local_fallback, sarvam

client = TestClient(app)
ANSWER = {"track": "dsa", "question_id": "hash-map", "transcript": "The hash function selects a bucket."}


def make_wav(seconds: int = 1) -> bytes:
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        wav.writeframes(bytes(16000 * seconds))
    return output.getvalue()


@pytest.fixture
def mock_sarvam(monkeypatch):
    def install(handler):
        monkeypatch.setattr(sarvam, "client", lambda key: httpx.AsyncClient(
            base_url="https://api.sarvam.ai",
            transport=httpx.MockTransport(handler),
            headers={"api-subscription-key": key},
        ))

    async def unavailable(_text):
        return None

    monkeypatch.setattr(local_fallback, "synthesize", unavailable)
    monkeypatch.setenv("SARVAM_API_KEY", "test-env-key")
    return install


def test_cloud_wav_contract_and_request_key(mock_sarvam):
    paths = []

    def upstream(request):
        assert request.headers["api-subscription-key"] == "test-header-key"
        path = request.url.path
        paths.append(path)
        if path == "/speech-to-text":
            for expected in [b"saaras:v4", b"codemix", b'name="keyterms"', b"hash function", b"FIFO", b"RIFF"]:
                assert expected in request.content
            return httpx.Response(200, json={
                "transcript": "Hash function से bucket मिलता है।",
                "language_probability": 0.1,
            })
        body = json.loads(request.content)
        if path == "/v1/chat/completions":
            assert body["model"] == "sarvam-105b-conversations"
            assert body["response_format"] == {"type": "json_object"}
            assert body["max_tokens"] == 260
            assert body["temperature"] == 0.4
            return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({
                "accuracy": 7,
                "reframe": "A hash function picks a bucket. Collisions can use chaining.",
                "follow_up": "What is the load factor?",
                "spoken_reply": "word " * 50,
            })}}]})
        assert body == {
            "model": "bulbul:v4-flash", "speaker": "simran_en_customer",
            "language_code": "en-IN", "text": " ".join(["word"] * 40),
            "output_audio_codec": "mp3",
        }
        return httpx.Response(200, json={"audios": ["SUQz"]})

    mock_sarvam(upstream)
    response = client.post("/api/turn", data=ANSWER, files={"audio": ("answer.wav", make_wav())},
                           headers={"X-Sarvam-Key": "test-header-key"})
    assert response.status_code == 200
    result = response.json()
    assert result["mode_used"] == "cloud"
    assert result["accuracy"] == 7
    assert result["audio_base64"] == "SUQz"
    assert paths == ["/speech-to-text", "/v1/chat/completions", "/text-to-speech"]


@pytest.mark.parametrize("status", [429, 503])
def test_upstream_failure_keeps_transcript_and_scores_locally(mock_sarvam, status, caplog):
    def upstream(request):
        assert request.headers["api-subscription-key"] == "test-env-key"
        if request.url.path == "/speech-to-text":
            return httpx.Response(200, json={"transcript": ANSWER["transcript"]})
        return httpx.Response(status)

    mock_sarvam(upstream)
    response = client.post("/api/turn", data={"track": "dsa", "question_id": "hash-map"},
                           files={"audio": ("answer.wav", make_wav())})
    assert response.status_code == 200
    result = response.json()
    assert result["mode_used"] == "local"
    assert result["transcript"] == ANSWER["transcript"]
    assert result["accuracy"] == 4
    assert f"HTTP {status}" in caplog.text
    assert "test-env-key" not in caplog.text


def test_rejects_long_audio_before_cloud(mock_sarvam):
    def upstream(_request):
        pytest.fail("Invalid audio must not reach Sarvam")

    mock_sarvam(upstream)
    response = client.post("/api/turn", data=ANSWER, files={"audio": ("answer.wav", make_wav(31))})
    assert response.status_code == 422


def test_cloud_clarifies_low_stt_confidence_without_scoring(mock_sarvam):
    def upstream(request):
        if request.url.path == "/speech-to-text":
            return httpx.Response(200, json={"transcript": ANSWER["transcript"], "confidence": .64})
        assert request.url.path == "/text-to-speech"
        return httpx.Response(200, json={"audios": ["SUQz"]})

    mock_sarvam(upstream)
    response = client.post("/api/repeat", data=ANSWER, files={"audio": ("answer.wav", make_wav())})
    assert response.status_code == 200
    assert response.json()["action"] == "clarify"
    assert response.json()["accuracy"] is None
