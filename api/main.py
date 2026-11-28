import json
from pathlib import Path

from fastapi import FastAPI, HTTPException

from providers import router
from providers.local_fallback import SAMPLES
from schemas import Answer, Result

app = FastAPI(title="Voice-First Interview Trainer")
TRACKS = {
    track: {question["id"]: question for question in json.loads(
        (Path(__file__).parent / "tracks" / f"{track}.json").read_text(encoding="utf-8")
    )}
    for track in ("dsa", "dbms")
}


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "mode_used": "local"}


@app.get("/api/tracks")
def tracks() -> dict:
    return {
        track: [
            {field: question[field] for field in ("id", "question", "keyterms")}
            for question in questions.values()
        ]
        for track, questions in TRACKS.items()
    }


@app.post("/api/turn", response_model=Result)
async def turn(answer: Answer) -> Result:
    question = get_question(answer)
    if answer.sample_id:
        track, question_id, transcript, duration = SAMPLES[answer.sample_id]
        if (answer.track, answer.question_id) != (track, question_id):
            raise HTTPException(status_code=422, detail="Sample does not match this question.")
        answer = answer.model_copy(update={
            "transcript": transcript, "confidence": None, "duration_seconds": duration,
        })
    return await router.evaluate(answer, question)


@app.post("/api/repeat", response_model=Result)
async def repeat(answer: Answer) -> Result:
    if answer.sample_id is not None:
        raise HTTPException(status_code=422, detail="Submit the English repeat transcript.")
    return await router.evaluate(answer, get_question(answer), repeat=True)


def get_question(answer: Answer) -> dict:
    question = TRACKS[answer.track].get(answer.question_id)
    if question is None:
        raise HTTPException(status_code=404, detail="Question not found in this track.")
    return question
