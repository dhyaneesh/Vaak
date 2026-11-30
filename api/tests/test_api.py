from pathlib import Path
import wave

import pytest
from fastapi.testclient import TestClient

from main import app
from providers import local_fallback, router

client = TestClient(app)
QUESTION = {"track": "dsa", "question_id": "hash-map"}


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.delenv("SARVAM_API_KEY", raising=False)
    router.clear_tts_cache()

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
    assert result["reframe_audio_base64"] is None


def test_tts_endpoint_local_and_validation(monkeypatch):
    calls = 0

    async def flaky_tts(_text):
        nonlocal calls
        calls += 1
        return None if calls == 1 else "TE9D"

    monkeypatch.setattr(local_fallback, "synthesize", flaky_tts)

    # First call returns None and must NOT be cached
    first_res = client.post("/api/tts", json={"text": "logarithmic"})
    assert first_res.status_code == 200
    assert first_res.json() == {"mode_used": "local", "audio_base64": None}

    # Second call succeeds and populates cache
    second_res = client.post("/api/tts", json={"text": "logarithmic"})
    assert second_res.status_code == 200
    assert second_res.json() == {"mode_used": "local", "audio_base64": "TE9D"}

    # Third call hits cache without calling local_fallback.synthesize again
    third_res = client.post("/api/tts", json={"text": "logarithmic"})
    assert third_res.status_code == 200
    assert third_res.json() == {"mode_used": "local", "audio_base64": "TE9D"}
    assert calls == 2

    bad_res = client.post("/api/tts", json={"text": "   "})
    assert bad_res.status_code == 422


@pytest.mark.parametrize(("confidence", "transcript"), [(0.64, "Hash function and buckets"), (0.9, "hash map")])
def test_clarify(confidence, transcript):
    response = client.post("/api/turn", json={**QUESTION, "transcript": transcript, "confidence": confidence})
    assert response.status_code == 200
    assert response.json()["action"] == "clarify"
    assert response.json()["accuracy"] is None


@pytest.mark.parametrize(("topic", "track"), [
    ("hash-map", "dsa"), ("binary-search", "dsa"), ("acid", "dbms"),
])
@pytest.mark.parametrize(("code", "language"), [
    ("hi", "Hindi"), ("ta", "Tamil"), ("te", "Telugu"),
])
def test_sample(topic, track, code, language):
    sample_id = f"{topic}-{code}"
    response = client.post("/api/turn", json={
        "track": track, "question_id": topic, "sample_id": sample_id,
        "comfort_language": language,
    })
    assert response.status_code == 200
    result = response.json()
    assert result["action"] == "evaluate"
    assert result["mode_used"] == "local"
    assert result["accuracy"] >= 8
    assert result["code_switch_percent"] > 0

    path = Path(__file__).resolve().parents[2] / "web" / "public" / "samples" / f"{sample_id}.wav"
    with wave.open(str(path), "rb") as clip:
        assert (clip.getnchannels(), clip.getframerate(), clip.getsampwidth()) == (1, 16000, 2)
        duration = clip.getnframes() / clip.getframerate()
    assert 3 < duration <= 30
    assert duration == pytest.approx(local_fallback.SAMPLES[sample_id][3], abs=0.005)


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


def test_companies_endpoint():
    response = client.get("/api/companies")
    assert response.status_code == 200
    packs = response.json()
    assert len(packs) == 4
    assert {p["id"] for p in packs} == {
        "tcs-infosys", "zoho-freshworks", "amazon-flipkart", "startup-backend",
    }
    assert all(len(p["questions"]) == 5 for p in packs)


def test_generate_questions_local_company_and_jd_and_custom_turn():
    # 1. Company preset
    preset_res = client.post("/api/questions/generate", json={"company_preset": "zoho-freshworks"})
    assert preset_res.status_code == 200
    preset = preset_res.json()
    assert preset["mode_used"] == "local"
    assert "Zoho" in preset["source_label"]
    assert len(preset["questions"]) == 5

    # 2. Pasted JD skill matching
    jd_res = client.post("/api/questions/generate", json={
        "company": "Razorpay",
        "role": "Backend Intern",
        "job_description": "Build REST APIs with PostgreSQL indexing, Redis caching, JWT auth, and Docker.",
        "count": 4,
    })
    assert jd_res.status_code == 200
    jd = jd_res.json()
    assert jd["mode_used"] == "local"
    assert jd["source_label"] == "Razorpay · Backend Intern"
    assert len(jd["questions"]) == 4
    assert len(jd["matched_skills"]) >= 2

    # 3. Stateless custom question turn + repeat evaluation
    custom_q = jd["questions"][0]
    turn_res = client.post("/api/turn", json={
        "track": "custom",
        "question_id": custom_q["id"],
        "custom_question": custom_q,
        "transcript": " ".join(custom_q["keyterms"]) + " hai aur yeh important hota hai",
        "duration_seconds": 8,
    })
    assert turn_res.status_code == 200
    turn_data = turn_res.json()
    assert turn_data["action"] == "evaluate"
    assert turn_data["accuracy"] > 0
    assert turn_data["reframe"] == custom_q["ideal_reframe"]

    rep_res = client.post("/api/repeat", json={
        "track": "custom",
        "question_id": custom_q["id"],
        "custom_question": custom_q,
        "transcript": custom_q["ideal_reframe"],
        "duration_seconds": 9,
    })
    assert rep_res.status_code == 200
    assert rep_res.json()["action"] == "evaluate"
    assert rep_res.json()["code_switch_percent"] == 0


def test_stt_stream_local_mode():
    with client.websocket_connect("/api/stt/stream?language_code=hi-IN") as ws:
        msg = ws.receive_json()
        assert msg == {"type": "unavailable", "reason": "local_mode"}
