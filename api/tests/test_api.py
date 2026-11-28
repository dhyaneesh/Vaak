import pytest
from fastapi.testclient import TestClient

from main import app
from providers import local_fallback

client = TestClient(app)
QUESTION = {"track": "dsa", "question_id": "hash-map"}


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.delenv("SARVAM_API_KEY", raising=False)

    async def unavailable(_text):
        return None

    monkeypatch.setattr(local_fallback, "synthesize", unavailable)


def test_health_and_tracks():
    assert client.get("/api/health").json() == {"status": "ok", "mode_used": "local"}
    tracks = client.get("/api/tracks").json()
    assert set(tracks) == {"dsa", "dbms"}
    assert all(len(questions) == 5 for questions in tracks.values())


def test_turn():
    response = client.post("/api/turn", json={
        **QUESTION, "transcript": "Um hash function se bucket milta hai",
        "confidence": 0.65, "duration_seconds": 7,
    })
    assert response.status_code == 200
    result = response.json()
    assert result["action"] == "evaluate"
    assert result["accuracy"] == 4
    assert result["code_switched_tokens"] == ["se", "hai"]
    assert result["filler_counts"]["um"] == 1
    assert result["wpm"] == 60
    assert len(result["spoken_reply"].split()) <= 40
    assert result["reframe"]
    assert result["audio_base64"] is None


@pytest.mark.parametrize(("confidence", "transcript"), [(0.64, "Hash function and buckets"), (0.9, "hash map")])
def test_clarify(confidence, transcript):
    response = client.post("/api/turn", json={**QUESTION, "transcript": transcript, "confidence": confidence})
    assert response.status_code == 200
    assert response.json()["action"] == "clarify"
    assert response.json()["accuracy"] is None


def test_sample():
    response = client.post("/api/turn", json={**QUESTION, "sample_id": "hash-map-hi"})
    assert response.status_code == 200
    assert response.json()["accuracy"] == 10


def test_repeat():
    response = client.post("/api/repeat", json={
        **QUESTION, "transcript": "A hash function finds a bucket and chaining handles collisions in O(1) average time.",
    })
    assert response.status_code == 200
    result = response.json()
    assert result["accuracy"] == 10
    assert result["code_switch_percent"] == 0
    assert result["wpm"] is None


def test_devanagari_and_tamil_tokens_keep_combining_marks():
    response = client.post("/api/turn", json={
        **QUESTION,
        "transcript": "hash function से bucket मिलता है। अगर collision हो तो chaining करते हैं।",
        "duration_seconds": 6.5,
    })
    assert response.status_code == 200
    result = response.json()
    assert result["code_switched_tokens"] == ["से", "मिलता", "है", "अगर", "हो", "तो", "करते", "हैं"]
    assert result["wpm"] == 120
