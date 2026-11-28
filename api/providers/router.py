from providers import local_fallback
from schemas import Answer, Result


async def evaluate(answer: Answer, question: dict, repeat: bool = False) -> Result:
    result = local_fallback.evaluate(answer, question, repeat)
    result.audio_base64 = await local_fallback.synthesize(result.spoken_reply)
    return result
