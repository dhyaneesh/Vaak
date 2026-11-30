import asyncio
from collections import OrderedDict
import logging
import os

import httpx

from providers import local_fallback, sarvam
from schemas import (
    Answer,
    GenerateQuestionsRequest,
    GenerateQuestionsResponse,
    Result,
    TtsResponse,
)

logger = logging.getLogger(__name__)
TTS_CACHE_MAX_ITEMS = 128
_TTS_CACHE: OrderedDict[tuple[str, str], str] = OrderedDict()


def clear_tts_cache() -> None:
    _TTS_CACHE.clear()


def _tts_cache_get(mode: str, text: str) -> str | None:
    cache_key = (mode, text)
    cached = _TTS_CACHE.get(cache_key)
    if cached is not None:
        _TTS_CACHE.move_to_end(cache_key)
    return cached


def _tts_cache_set(mode: str, text: str, audio: str | None) -> None:
    if not audio:
        return
    cache_key = (mode, text)
    _TTS_CACHE[cache_key] = audio
    _TTS_CACHE.move_to_end(cache_key)
    while len(_TTS_CACHE) > TTS_CACHE_MAX_ITEMS:
        _TTS_CACHE.popitem(last=False)


def sarvam_key(request_key: str | None) -> str:
    return (request_key or "").strip() or os.getenv("SARVAM_API_KEY", "").strip()


async def evaluate(
    answer: Answer,
    question: dict,
    repeat: bool = False,
    *,
    request_key: str | None = None,
    wav: bytes | None = None,
    keyterms: list[str] | None = None,
) -> Result:
    key = sarvam_key(request_key)
    if key:
        try:
            async with asyncio.timeout(12), sarvam.client(key) as http:
                if wav is not None:
                    stt = await sarvam.transcribe(http, wav, keyterms or question["keyterms"])
                    answer = answer.model_copy(update={
                        "transcript": stt.transcript,
                        "confidence": stt.confidence,
                    })
                result = local_fallback.evaluate(answer, question, repeat)
                if result.action == "evaluate":
                    coaching = await sarvam.coach(http, result.transcript, question, repeat)
                    result.accuracy = coaching.accuracy
                    result.reframe = coaching.reframe
                    result.follow_up = coaching.follow_up
                    result.spoken_reply = " ".join(coaching.spoken_reply.split()[:40])

                if result.action == "evaluate" and not repeat and result.reframe:
                    async def safe_reframe_tts(text: str) -> str | None:
                        try:
                            return await sarvam.synthesize(http, text)
                        except (httpx.HTTPStatusError, httpx.RequestError, TimeoutError, ValueError) as err:
                            logger.warning("Sarvam reframe TTS failed (%s).", type(err).__name__)
                            return None

                    result.audio_base64, result.reframe_audio_base64 = await asyncio.gather(
                        sarvam.synthesize(http, result.spoken_reply),
                        safe_reframe_tts(result.reframe),
                    )
                else:
                    result.audio_base64 = await sarvam.synthesize(http, result.spoken_reply)
                result.mode_used = "cloud"
                return result
        except httpx.HTTPStatusError as error:
            logger.warning("Sarvam %s returned HTTP %d. Using local mode.",
                           error.request.url.path, error.response.status_code)
        except (httpx.RequestError, TimeoutError, ValueError, KeyError, IndexError, TypeError) as error:
            logger.warning("Sarvam request failed (%s). Using local mode.", type(error).__name__)

    result = local_fallback.evaluate(answer, question, repeat)
    if result.action == "evaluate" and not repeat and result.reframe:
        result.audio_base64, result.reframe_audio_base64 = await asyncio.gather(
            local_fallback.synthesize(result.spoken_reply),
            local_fallback.synthesize(result.reframe),
        )
    else:
        result.audio_base64 = await local_fallback.synthesize(result.spoken_reply)
    return result


async def synthesize_phrase(
    text: str, *, request_key: str | None = None,
) -> TtsResponse:
    cleaned = text.strip()
    key = sarvam_key(request_key)
    if key:
        cached = _tts_cache_get("cloud", cleaned)
        if cached is not None:
            return TtsResponse(mode_used="cloud", audio_base64=cached)
        try:
            async with asyncio.timeout(8), sarvam.client(key) as http:
                audio = await sarvam.synthesize(http, cleaned)
                _tts_cache_set("cloud", cleaned, audio)
                return TtsResponse(mode_used="cloud", audio_base64=audio)
        except httpx.HTTPStatusError as error:
            logger.warning("Sarvam %s returned HTTP %d. Using local TTS.",
                           error.request.url.path, error.response.status_code)
        except (httpx.RequestError, TimeoutError, ValueError, KeyError, IndexError, TypeError) as error:
            logger.warning("Sarvam phrase TTS failed (%s). Using local TTS.", type(error).__name__)

    cached_local = _tts_cache_get("local", cleaned)
    if cached_local is not None:
        return TtsResponse(mode_used="local", audio_base64=cached_local)
    audio = await local_fallback.synthesize(cleaned)
    _tts_cache_set("local", cleaned, audio)
    return TtsResponse(mode_used="local", audio_base64=audio)


async def generate_questions(
    req: GenerateQuestionsRequest,
    company_packs: dict[str, dict],
    jd_bank: list[dict],
    base_tracks: dict[str, dict[str, dict]],
    *,
    request_key: str | None = None,
) -> GenerateQuestionsResponse:
    has_custom_text = bool(
        req.job_description.strip() or req.company.strip() or req.role.strip()
    )
    key = sarvam_key(request_key)
    if key and has_custom_text:
        try:
            async with asyncio.timeout(20), sarvam.client(key) as http:
                batch = await sarvam.generate_questions(http, req)
                if req.company.strip() and req.role.strip():
                    label = f"{req.company.strip()} · {req.role.strip()}"
                elif req.company.strip():
                    label = f"{req.company.strip()} · Custom Prep"
                elif req.role.strip():
                    label = f"{req.role.strip()} · JD Tailored"
                else:
                    label = "Custom Job Description"
                return GenerateQuestionsResponse(
                    mode_used="cloud",
                    source_label=label,
                    matched_skills=batch.matched_skills[:8],
                    questions=batch.questions[: req.count],
                )
        except httpx.HTTPStatusError as error:
            logger.warning("Sarvam %s returned HTTP %d. Using local JD matcher.",
                           error.request.url.path, error.response.status_code)
        except (httpx.RequestError, TimeoutError, ValueError, KeyError, IndexError, TypeError) as error:
            logger.warning("Sarvam JD generation failed (%s). Using local JD matcher.", type(error).__name__)

    return local_fallback.generate_questions(req, company_packs, jd_bank, base_tracks)
