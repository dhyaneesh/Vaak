import asyncio
import base64
from collections import Counter
import logging
import re
import unicodedata

import aiohttp
import edge_tts

from schemas import Answer, CustomQuestion, GenerateQuestionsRequest, GenerateQuestionsResponse, Result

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
    "hash-map-hi": (
        "dsa", "hash-map",
        "Hash function से bucket मिलता है। अगर collision हो, तो chaining करते हैं। Average lookup O(1) होता है।",
        9.79,
    ),
    "binary-search-hi": (
        "dsa", "binary-search",
        "Sorted array में target को middle element से compare करते हैं। हर step में आधा search space छोड़ देते हैं, इसलिए time complexity O(log n) होती है।",
        11.95,
    ),
    "acid-hi": (
        "dbms", "acid",
        "Atomicity का मतलब all or nothing है। Consistency constraints बनाए रखती है। Isolation concurrent transactions को अलग रखती है। Durability से committed data बना रहता है।",
        15.19,
    ),
    "hash-map-ta": (
        "dsa", "hash-map",
        "Hash function மூலமாக bucket கிடைக்கும். Collision வந்தால் chaining பயன்படுத்துவோம். Average lookup O(1) ஆக இருக்கும்.",
        9.96,
    ),
    "binary-search-ta": (
        "dsa", "binary-search",
        "Sorted array ல target ஐ middle element உடன் compare பண்ணுவோம். ஒவ்வொரு step லயும் பாதி search space ஐ நீக்குவோம். Time complexity O(log n).",
        11.98,
    ),
    "acid-ta": (
        "dbms", "acid",
        "Atomicity என்றால் all or nothing. Consistency constraints ஐ காக்கும். Isolation concurrent transactions ஐ தனியாக வைக்கும். Durability committed data வை சேமிக்கும்.",
        13.49,
    ),
    "hash-map-te": (
        "dsa", "hash-map",
        "Hash function తో bucket ఎంచుకుంటాం. Collision వస్తే chaining వాడతాం. Average lookup O(1) లో జరుగుతుంది.",
        9.12,
    ),
    "binary-search-te": (
        "dsa", "binary-search",
        "Sorted array లో target ని middle element తో compare చేస్తాం. ప్రతి step లో search space సగం తగ్గుతుంది. Time complexity O(log n).",
        11.21,
    ),
    "acid-te": (
        "dbms", "acid",
        "Atomicity అంటే all or nothing. Consistency constraints ని కాపాడుతుంది. Isolation concurrent transactions ని వేరుగా ఉంచుతుంది. Durability వల్ల committed data నిలుస్తుంది.",
        13.78,
    ),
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
        spoken_reply = "Good practice. Listen to your replay and check which technical points you included."
    elif matched >= len(question["rubric"]):
        spoken_reply = "Great technical explanation. Now listen to the clear English version and repeat it at your own pace."
    else:
        spoken_reply = "Good start. Listen to the clear English version below and include all the key terms when you repeat."
    return Result(
        action="evaluate", mode_used="local", transcript=transcript, accuracy=accuracy,
        code_switched_tokens=list(dict.fromkeys(switched)),
        code_switch_percent=round(100 * len(switched) / len(words), 1),
        filler_counts={filler: counts[filler] for filler in FILLERS},
        wpm=round(60 * len(words) / answer.duration_seconds) if answer.duration_seconds else None,
        reframe=question["ideal_reframe"], follow_up=question["follow_up"],
        spoken_reply=" ".join(spoken_reply.split()[:40]), audio_base64=None,
    )


def _match_phrases(haystack: str, phrases: list[str]) -> list[str]:
    hits: list[str] = []
    for phrase in phrases:
        cleaned = " ".join(WORD.findall(phrase.casefold()))
        if cleaned and f" {cleaned} " in f" {haystack} ":
            hits.append(phrase)
    return hits


def generate_questions(
    req: GenerateQuestionsRequest,
    company_packs: dict[str, dict],
    jd_bank: list[dict],
    base_tracks: dict[str, dict[str, dict]],
) -> GenerateQuestionsResponse:
    preset_pack = company_packs.get(req.company_preset or "")
    has_custom_text = bool(
        req.job_description.strip() or req.company.strip() or req.role.strip()
    )

    # Pure 1-click company preset with no custom JD text
    if preset_pack and not has_custom_text:
        questions = [CustomQuestion.model_validate(item) for item in preset_pack["questions"][: req.count]]
        return GenerateQuestionsResponse(
            mode_used="local",
            source_label=f"{preset_pack['name']} · Usually Asked",
            matched_skills=list(preset_pack["tags"]),
            questions=questions,
        )

    raw_query = " ".join(part.strip() for part in (req.company, req.role, req.job_description) if part.strip())
    normalized_query = " ".join(WORD.findall(raw_query.casefold()))

    # Detect if typed company name matches a known company pack
    matched_company_pack = preset_pack
    if matched_company_pack is None and req.company.strip():
        comp_low = req.company.casefold()
        for pack in company_packs.values():
            if any(part.strip().casefold() in comp_low for part in pack["name"].split("/")):
                matched_company_pack = pack
                break

    # Build deduplicated candidate pool across JD bank, company packs, and core tracks
    candidates: list[tuple[dict, list[str], bool]] = []
    seen_ids: set[str] = set()

    def add_candidate(item: dict, extra_skills: list[str], from_company: bool) -> None:
        if item["id"] in seen_ids:
            return
        seen_ids.add(item["id"])
        candidates.append((item, extra_skills, from_company))

    if matched_company_pack:
        for item in matched_company_pack["questions"]:
            add_candidate(item, matched_company_pack["tags"], True)
    for item in jd_bank:
        add_candidate(item, item.get("skills", []), False)
    for pack in company_packs.values():
        for item in pack["questions"]:
            add_candidate(item, pack["tags"], False)
    for track_name, track_items in base_tracks.items():
        for item in track_items.values():
            add_candidate(item, [track_name], False)

    scored: list[tuple[int, int, dict, list[str]]] = []
    for idx, (item, skills, from_company) in enumerate(candidates):
        skill_hits = _match_phrases(normalized_query, skills)
        term_hits = _match_phrases(normalized_query, item.get("keyterms", []))
        rubric_terms = [t for group in item.get("rubric", []) for t in group[:2]]
        rubric_hits = _match_phrases(normalized_query, rubric_terms)
        score = (
            len(skill_hits) * 4
            + len(term_hits) * 2
            + min(len(rubric_hits), 3)
            + (3 if from_company else 0)
        )
        matched_labels = list(dict.fromkeys([*skill_hits, *term_hits]))[:3]
        scored.append((score, -idx, item, matched_labels))

    scored.sort(key=lambda row: (row[0], row[1]), reverse=True)
    selected = scored[: req.count]

    matched_skills: list[str] = []
    questions: list[CustomQuestion] = []
    for score, _neg_idx, item, labels in selected:
        for label in labels:
            if label not in matched_skills:
                matched_skills.append(label)
        reason = item.get("matched_reason")
        if labels:
            reason = f"Matched JD: {', '.join(labels)}"
        elif score > 0 and matched_company_pack:
            reason = f"Usually asked for {matched_company_pack['name']}"
        elif not reason:
            reason = "Core placement fundamentals"
        questions.append(CustomQuestion.model_validate({**item, "matched_reason": reason}))

    if req.company.strip() and req.role.strip():
        source_label = f"{req.company.strip()} · {req.role.strip()}"
    elif req.company.strip():
        source_label = f"{req.company.strip()} · Custom Prep"
    elif req.role.strip():
        source_label = f"{req.role.strip()} · JD Match"
    elif matched_company_pack:
        source_label = f"{matched_company_pack['name']} · Custom JD"
    else:
        source_label = "Custom Job Description"

    return GenerateQuestionsResponse(
        mode_used="local",
        source_label=source_label,
        matched_skills=matched_skills[:8],
        questions=questions,
    )
