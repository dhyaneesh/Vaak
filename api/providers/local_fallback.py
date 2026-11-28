import asyncio
import base64
from collections import Counter
import logging
import re
import unicodedata

import aiohttp
import edge_tts

from schemas import Answer, Result

logger = logging.getLogger(__name__)
INDIC_MARKS = re.escape("".join(
    chr(code)
    for start, end in ((0x0900, 0x097F), (0x0B80, 0x0BFF), (0x0C00, 0x0C7F))
    for code in range(start, end + 1)
    if unicodedata.category(chr(code)).startswith("M")
))
WORD_CHAR = rf"(?:[^\W_]|[{INDIC_MARKS}])"
WORD = re.compile(rf"{WORD_CHAR}+(?:[’'-]{WORD_CHAR}+)*")
FILLERS = ("um", "uh", "like", "basically", "actually")
MIXED_WORDS = frozenset(
    "hai hain ho hota hoti hote mein me ka ki ke ko se aur ya yeh ye woh agar toh "
    "karta karte karna nahi nahin kya matlab lekin tab ek appadi irukku irukkum "
    "pannum panni panna pannuvom na namma illa enna adhu idhu rendu aprom "
    "undi untundi ante kani kosam tho kuda ayyithe".split()
)
SAMPLES = {
    "hash-map-hi": ("dsa", "hash-map", "Hash function se bucket milta hai. Agar collision ho toh chaining karte hain. Lookup O(1) hota hai.", 10),
    "binary-search-ta": ("dsa", "binary-search", "Sorted array la middle element compare pannuvom. Ovvoru step layum half discard panni logarithmic time la find pannuvom.", 10),
    "acid-hi": ("dbms", "acid", "Transaction mein atomicity ka matlab all or nothing hai. Consistency constraints rakhti hai aur isolation concurrent changes ko handle karta hai. Durability se committed data persist hota hai.", 14),
}


async def synthesize(spoken_reply: str) -> str | None:
    speech = edge_tts.Communicate(spoken_reply, "en-IN-NeerjaNeural")

    async def collect() -> bytes:
        audio = bytearray()
        async for chunk in speech.stream():
            if chunk["type"] == "audio":
                audio.extend(chunk["data"])
        return bytes(audio)

    try:
        audio = await asyncio.wait_for(collect(), timeout=2)
    except (TimeoutError, OSError, aiohttp.ClientError, edge_tts.exceptions.EdgeTTSException) as error:
        logger.warning("Local TTS unavailable (%s).", getattr(error, "status", type(error).__name__))
        return None
    return base64.b64encode(audio).decode("ascii") if audio else None


def evaluate(answer: Answer, question: dict, repeat: bool = False) -> Result:
    transcript = answer.transcript.strip()
    words = WORD.findall(transcript)
    if len(words) < 3 or (answer.confidence is not None and answer.confidence < 0.65):
        language = "English" if repeat else answer.comfort_language
        return Result(
            action="clarify", mode_used="local", transcript=transcript,
            accuracy=None, code_switched_tokens=[], code_switch_percent=None,
            filler_counts={}, wpm=None, reframe=None, follow_up=None,
            spoken_reply=f"Could you repeat that? You can answer in {language}.", audio_base64=None,
        )

    counts = Counter(word.casefold() for word in words)
    switched = [
        word for word in words
        if word.casefold() in MIXED_WORDS
        or any("\u0900" <= char <= "\u097f" or "\u0b80" <= char <= "\u0c7f" for char in word)
    ]
    normalized_words = " ".join(WORD.findall(transcript.casefold()))
    matched = sum(
        any(f" {' '.join(WORD.findall(term.casefold()))} " in f" {normalized_words} " for term in concept)
        for concept in question["rubric"]
    )
    accuracy = round(10 * matched / len(question["rubric"]), 1)
    if repeat:
        spoken_reply = "Good practice. Review your replay and check which technical points you included."
    else:
        spoken_reply = "Try saying this in English. " + question["ideal_reframe"]
    return Result(
        action="evaluate", mode_used="local", transcript=transcript, accuracy=accuracy,
        code_switched_tokens=list(dict.fromkeys(switched)),
        code_switch_percent=round(100 * len(switched) / len(words), 1),
        filler_counts={filler: counts[filler] for filler in FILLERS},
        wpm=round(60 * len(words) / answer.duration_seconds) if answer.duration_seconds else None,
        reframe=question["ideal_reframe"], follow_up=question["follow_up"],
        spoken_reply=" ".join(spoken_reply.split()[:40]), audio_base64=None,
    )
