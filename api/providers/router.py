import asyncio
import logging
import os

import httpx

from providers import local_fallback, sarvam
from schemas import Answer, Result

logger = logging.getLogger(__name__)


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
                result.audio_base64 = await sarvam.synthesize(http, result.spoken_reply)
                result.mode_used = "cloud"
                return result
        except httpx.HTTPStatusError as error:
            logger.warning("Sarvam %s returned HTTP %d. Using local mode.",
                           error.request.url.path, error.response.status_code)
        except (httpx.RequestError, TimeoutError, ValueError, KeyError, IndexError, TypeError) as error:
            logger.warning("Sarvam request failed (%s). Using local mode.", type(error).__name__)

    result = local_fallback.evaluate(answer, question, repeat)
    result.audio_base64 = await local_fallback.synthesize(result.spoken_reply)
    return result
