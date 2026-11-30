import asyncio
import io
import json
import wave

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import main
from main import app
from providers import local_fallback, router, sarvam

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
        router.clear_tts_cache()
        monkeypatch.setattr(sarvam, "client", lambda key: httpx.AsyncClient(
            base_url="https://api.sarvam.ai",
            transport=httpx.MockTransport(handler),
            headers={"api-subscription-key": key},
        ))

    async def unavailable(_text):
        return None

    router.clear_tts_cache()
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
        assert body["model"] == "bulbul:v4-flash"
        assert body["speaker"] == "simran_en_customer"
        assert body["language_code"] == "en-IN"
        assert body["output_audio_codec"] == "mp3"
        if body["text"] == " ".join(["word"] * 40):
            return httpx.Response(200, json={"audios": ["SUQz"]})
        assert body["text"] == "A hash function picks a bucket. Collisions can use chaining."
        return httpx.Response(200, json={"audios": ["UkVG"]})

    mock_sarvam(upstream)
    response = client.post("/api/turn", data=ANSWER, files={"audio": ("answer.wav", make_wav())},
                           headers={"X-Sarvam-Key": "test-header-key"})
    assert response.status_code == 200
    result = response.json()
    assert result["mode_used"] == "cloud"
    assert result["accuracy"] == 7
    assert result["audio_base64"] == "SUQz"
    assert result["reframe_audio_base64"] == "UkVG"
    assert paths == ["/speech-to-text", "/v1/chat/completions", "/text-to-speech", "/text-to-speech"]


def test_cloud_phrase_tts_and_fallback(mock_sarvam):
    calls = 0

    def upstream_ok(request):
        nonlocal calls
        calls += 1
        assert request.url.path == "/text-to-speech"
        body = json.loads(request.content)
        assert body["model"] == "bulbul:v4-flash"
        assert body["speaker"] == "simran_en_customer"
        assert body["text"] == "logarithmic"
        return httpx.Response(200, json={"audios": ["TE9H"]})

    mock_sarvam(upstream_ok)
    ok_res = client.post("/api/tts", json={"text": "logarithmic"})
    assert ok_res.status_code == 200
    assert ok_res.json() == {"mode_used": "cloud", "audio_base64": "TE9H"}

    # Second identical request is served from the server-side cache
    cached_res = client.post("/api/tts", json={"text": "logarithmic"})
    assert cached_res.status_code == 200
    assert cached_res.json() == {"mode_used": "cloud", "audio_base64": "TE9H"}
    assert calls == 1

    mock_sarvam(lambda _req: httpx.Response(503))
    fb_res = client.post("/api/tts", json={"text": "logarithmic"})
    assert fb_res.status_code == 200
    assert fb_res.json() == {"mode_used": "local", "audio_base64": None}


def test_stt_stream_respects_max_duration(monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", "test-env-key")
    monkeypatch.setattr(main, "STREAM_MAX_SECONDS", 0.05)

    class IdleUpstream:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def send(self, _payload):
            return None

        def __aiter__(self):
            return self

        async def __anext__(self):
            await asyncio.sleep(10)
            raise StopAsyncIteration

    monkeypatch.setattr(main.websockets, "connect", lambda *args, **kwargs: IdleUpstream())

    with client.websocket_connect("/api/stt/stream?language_code=hi-IN") as ws:
        assert ws.receive_json() == {"type": "ready"}
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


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


def test_cloud_jd_generation_and_fallback(mock_sarvam, caplog):
    def upstream_ok(request):
        assert request.url.path == "/v1/chat/completions"
        body = json.loads(request.content)
        assert body["model"] == "sarvam-105b-conversations"
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({
            "matched_skills": ["FastAPI", "PostgreSQL"],
            "questions": [{
                "id": "cloud-q1",
                "question": "How does FastAPI validate request payloads using Pydantic?",
                "keyterms": ["Pydantic", "schema", "validation", "422", "type hints"],
                "rubric": [["pydantic"], ["validation", "validate"], ["422"], ["type hints", "schema"]],
                "ideal_reframe": "FastAPI uses Python type hints with Pydantic models to validate incoming JSON automatically. Invalid payloads are rejected with a structured HTTP 422 response before reaching handler logic.",
                "follow_up": "When would you add a custom field validator?",
                "matched_reason": "Tailored for FastAPI JD",
            }],
        })}}]})

    mock_sarvam(upstream_ok)
    res = client.post("/api/questions/generate", json={
        "company": "Acme",
        "role": "Python Intern",
        "job_description": "FastAPI and PostgreSQL services",
        "count": 1,
    })
    assert res.status_code == 200
    data = res.json()
    assert data["mode_used"] == "cloud"
    assert data["questions"][0]["id"] == "cloud-q1"

    # Graceful fallback on Sarvam HTTP 500
    mock_sarvam(lambda _req: httpx.Response(500))
    fallback_res = client.post("/api/questions/generate", json={
        "job_description": "PostgreSQL and Redis backend APIs",
        "count": 3,
    })
    assert fallback_res.status_code == 200
    assert fallback_res.json()["mode_used"] == "local"
    assert len(fallback_res.json()["questions"]) == 3
    assert "HTTP 500" in caplog.text
