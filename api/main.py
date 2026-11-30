import asyncio
import base64
import io
import json
import logging
from pathlib import Path
from typing import Annotated
from urllib.parse import urlencode
import wave

from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from starlette.datastructures import UploadFile
import websockets

from providers import router
from providers.local_fallback import SAMPLES
from schemas import (
    Answer,
    GenerateQuestionsRequest,
    GenerateQuestionsResponse,
    Result,
    TtsRequest,
    TtsResponse,
)

logger = logging.getLogger(__name__)
app = FastAPI(title="Voice-First Interview Trainer")
TRACKS_DIR = Path(__file__).parent / "tracks"
TRACKS = {
    track: {question["id"]: question for question in json.loads(
        (TRACKS_DIR / f"{track}.json").read_text(encoding="utf-8")
    )}
    for track in ("dsa", "dbms")
}
COMPANIES = {
    pack["id"]: pack
    for pack in json.loads((TRACKS_DIR / "companies.json").read_text(encoding="utf-8"))
}
JD_BANK = json.loads((TRACKS_DIR / "jd_bank.json").read_text(encoding="utf-8"))


@app.get("/api/health")
def health(x_sarvam_key: Annotated[str | None, Header()] = None) -> dict:
    mode = "cloud" if router.sarvam_key(x_sarvam_key) else "local"
    return {"status": "ok", "mode_used": mode}


@app.get("/api/tracks")
def tracks() -> dict:
    return {
        track: [
            {field: question[field] for field in ("id", "question", "keyterms")}
            for question in questions.values()
        ]
        for track, questions in TRACKS.items()
    }


@app.get("/api/companies")
def companies() -> list[dict]:
    return [
        {
            "id": pack["id"],
            "name": pack["name"],
            "focus": pack["focus"],
            "tags": pack["tags"],
            "questions": pack["questions"],
        }
        for pack in COMPANIES.values()
    ]


@app.post("/api/questions/generate", response_model=GenerateQuestionsResponse)
async def generate_questions(
    payload: GenerateQuestionsRequest,
    x_sarvam_key: Annotated[str | None, Header()] = None,
) -> GenerateQuestionsResponse:
    if not (
        payload.company_preset
        or payload.job_description.strip()
        or payload.company.strip()
        or payload.role.strip()
    ):
        raise HTTPException(
            status_code=422,
            detail="Choose a company preset or enter a company, role, or job description.",
        )
    if payload.company_preset and payload.company_preset not in COMPANIES:
        raise HTTPException(status_code=404, detail="Company preset not found.")
    return await router.generate_questions(
        payload, COMPANIES, JD_BANK, TRACKS, request_key=x_sarvam_key,
    )


@app.post("/api/turn", response_model=Result)
async def turn(
    request: Request, x_sarvam_key: Annotated[str | None, Header()] = None,
) -> Result:
    answer, wav = await read_answer(request)
    question = get_question(answer)
    if answer.sample_id:
        track, question_id, transcript, duration = SAMPLES[answer.sample_id]
        if (answer.track, answer.question_id) != (track, question_id):
            raise HTTPException(status_code=422, detail="Sample does not match this question.")
        answer = answer.model_copy(update={
            "transcript": transcript, "confidence": None, "duration_seconds": duration,
        })
    return await evaluate(answer, question, x_sarvam_key, wav)


@app.post("/api/repeat", response_model=Result)
async def repeat(
    request: Request, x_sarvam_key: Annotated[str | None, Header()] = None,
) -> Result:
    answer, wav = await read_answer(request)
    if answer.sample_id is not None:
        raise HTTPException(status_code=422, detail="Submit the English repeat transcript.")
    return await evaluate(answer, get_question(answer), x_sarvam_key, wav, repeat=True)


@app.post("/api/tts", response_model=TtsResponse)
async def tts(
    payload: TtsRequest,
    x_sarvam_key: Annotated[str | None, Header()] = None,
) -> TtsResponse:
    if not payload.text.strip():
        raise HTTPException(status_code=422, detail="Provide text to synthesize.")
    return await router.synthesize_phrase(payload.text, request_key=x_sarvam_key)


ALLOWED_STREAM_LANGS = {"hi-IN", "ta-IN", "te-IN", "en-IN", "auto"}
ALLOWED_STREAM_MODES = {"transcribe", "translate"}
STREAM_MAX_SECONDS = 35


@app.websocket("/api/stt/stream")
async def stt_stream(ws: WebSocket) -> None:
    await ws.accept()
    key = router.sarvam_key(ws.headers.get("x-sarvam-key"))
    if not key:
        await ws.send_json({"type": "unavailable", "reason": "local_mode"})
        await ws.close(code=1000)
        return

    language_code = ws.query_params.get("language_code", "hi-IN")
    if language_code not in ALLOWED_STREAM_LANGS:
        language_code = "hi-IN"
    mode = ws.query_params.get("mode", "transcribe")
    if mode not in ALLOWED_STREAM_MODES:
        mode = "transcribe"

    query = urlencode({
        "model": "saaras:v4",
        "language_code": language_code,
        "mode": mode,
        "sample_rate": "16000",
        "encoding": "linear16",
        "endpointing": "vad",
    })
    upstream_url = f"wss://api.sarvam.ai/speech-to-text-realtime/ws?{query}"

    try:
        async with websockets.connect(
            upstream_url,
            additional_headers={"Api-Subscription-Key": key},
            open_timeout=5,
            close_timeout=2,
            max_size=2 * 1024 * 1024,
        ) as upstream:
            await ws.send_json({"type": "ready"})

            async def client_to_sarvam() -> None:
                try:
                    while True:
                        message = await ws.receive()
                        if message.get("type") == "websocket.disconnect":
                            break
                        raw_bytes = message.get("bytes")
                        if raw_bytes:
                            await upstream.send(json.dumps({
                                "event": "audio_input",
                                "audio": base64.b64encode(raw_bytes).decode("ascii"),
                            }))
                            continue
                        text_payload = message.get("text")
                        if text_payload:
                            try:
                                ctrl = json.loads(text_payload)
                            except json.JSONDecodeError:
                                continue
                            ctrl_type = ctrl.get("type")
                            if ctrl_type in ("flush", "end"):
                                await upstream.send(json.dumps({"event": "end"}))
                                if ctrl_type == "end":
                                    break
                except WebSocketDisconnect:
                    pass

            async def sarvam_to_client() -> None:
                async for raw in upstream:
                    if not isinstance(raw, str):
                        continue
                    try:
                        event = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    name = event.get("event")
                    if name == "transcript.partial":
                        await ws.send_json({"type": "partial", "text": event.get("text", "")})
                    elif name == "transcript.final":
                        await ws.send_json({"type": "final", "text": event.get("text", "")})
                    elif name in ("vad.speech_start", "vad.speech_end"):
                        await ws.send_json({"type": "vad", "event": name})
                    elif name == "error":
                        logger.warning("Sarvam realtime STT error: %s", event.get("message", name))
                        if event.get("is_fatal"):
                            await ws.send_json({
                                "type": "unavailable",
                                "reason": event.get("message", "stream_error"),
                            })
                            break

            tasks = [
                asyncio.create_task(client_to_sarvam()),
                asyncio.create_task(sarvam_to_client()),
            ]
            done, pending = await asyncio.wait(
                tasks,
                timeout=STREAM_MAX_SECONDS,
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            for task in done:
                exc = task.exception()
                if exc and not isinstance(exc, (WebSocketDisconnect, websockets.ConnectionClosed)):
                    logger.warning("Sarvam STT proxy task ended with %s", type(exc).__name__)
    except Exception as error:
        logger.warning("Sarvam realtime STT unavailable (%s).", type(error).__name__)
        try:
            await ws.send_json({"type": "unavailable", "reason": "upstream_unavailable"})
        except Exception:
            pass
    finally:
        try:
            await ws.close(code=1000)
        except Exception:
            pass


async def evaluate(
    answer: Answer, question: dict, key: str | None, wav: bytes | None, repeat: bool = False,
) -> Result:
    if answer.track == "custom":
        terms = list(question["keyterms"])
    else:
        terms = [term for item in TRACKS[answer.track].values() for term in item["keyterms"]]
    return await router.evaluate(answer, question, repeat, request_key=key, wav=wav, keyterms=terms)


async def read_answer(request: Request) -> tuple[Answer, bytes | None]:
    wav = None
    try:
        if request.headers.get("content-type", "").startswith("multipart/form-data"):
            async with request.form(max_files=1, max_fields=12) as form:
                fields = dict(form)
                upload = fields.pop("audio", None)
                if isinstance(fields.get("custom_question"), str) and fields["custom_question"].strip():
                    fields["custom_question"] = json.loads(fields["custom_question"])
                answer = Answer.model_validate(fields)
                if not isinstance(upload, UploadFile) or answer.sample_id is not None:
                    raise HTTPException(status_code=422, detail="Upload a WAV in the audio field without a sample ID.")
                wav = await upload.read(10 * 1024 * 1024 + 1)
                duration = wav_duration(wav)
                answer = answer.model_copy(update={"duration_seconds": duration})
        else:
            answer = Answer.model_validate(await request.json())
    except ValidationError as error:
        raise HTTPException(
            status_code=422, detail=error.errors(include_context=False, include_input=False),
        ) from error
    except (ValueError, UnicodeError) as error:
        raise HTTPException(status_code=422, detail="Invalid answer body.") from error
    return answer, wav


def wav_duration(data: bytes) -> float:
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="The audio upload exceeds 10 MB.")
    try:
        with wave.open(io.BytesIO(data)) as wav:
            frames = wav.getnframes()
            duration = frames / wav.getframerate()
            if not 0 < duration <= 30:
                raise HTTPException(status_code=422, detail="Use a WAV clip up to 30 seconds long.")
            if len(wav.readframes(frames)) != frames * wav.getnchannels() * wav.getsampwidth():
                raise wave.Error("Truncated WAV")
            return duration
    except (wave.Error, EOFError) as error:
        raise HTTPException(status_code=422, detail="Upload a valid PCM WAV clip.") from error


def get_question(answer: Answer) -> dict:
    if answer.track == "custom":
        if answer.custom_question is None:
            raise HTTPException(status_code=422, detail="Provide custom_question when track is custom.")
        return answer.custom_question.model_dump()
    question = TRACKS[answer.track].get(answer.question_id)
    if question is None:
        raise HTTPException(status_code=404, detail="Question not found in this track.")
    return question
