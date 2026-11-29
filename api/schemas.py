from typing import Literal

from pydantic import BaseModel, Field


class CustomQuestion(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    question: str = Field(min_length=5, max_length=400)
    keyterms: list[str] = Field(min_length=1, max_length=20)
    rubric: list[list[str]] = Field(min_length=1, max_length=10)
    ideal_reframe: str = Field(min_length=5, max_length=700)
    follow_up: str = Field(min_length=5, max_length=250)
    matched_reason: str | None = Field(default=None, max_length=160)


class Answer(BaseModel):
    track: Literal["dsa", "dbms", "custom"]
    question_id: str = Field(min_length=1, max_length=80)
    transcript: str = Field(default="", max_length=3000)
    confidence: float | None = Field(default=None, ge=0, le=1)
    duration_seconds: float | None = Field(default=None, gt=0, le=30)
    sample_id: Literal[
        "hash-map-hi", "binary-search-hi", "acid-hi",
        "hash-map-ta", "binary-search-ta", "acid-ta",
        "hash-map-te", "binary-search-te", "acid-te",
    ] | None = None
    comfort_language: Literal["Hindi", "Tamil", "Telugu"] = "Hindi"
    custom_question: CustomQuestion | None = None


class Result(BaseModel):
    action: Literal["evaluate", "clarify"]
    mode_used: Literal["local", "cloud"]
    transcript: str
    accuracy: float | None = Field(ge=0, le=10)
    code_switched_tokens: list[str]
    code_switch_percent: float | None
    filler_counts: dict[str, int]
    wpm: int | None
    reframe: str | None
    follow_up: str | None
    spoken_reply: str
    audio_base64: str | None
    reframe_audio_base64: str | None = None


class TtsRequest(BaseModel):
    text: str = Field(min_length=1, max_length=400)


class TtsResponse(BaseModel):
    mode_used: Literal["local", "cloud"]
    audio_base64: str | None


class GenerateQuestionsRequest(BaseModel):
    company: str = Field(default="", max_length=100)
    role: str = Field(default="", max_length=120)
    job_description: str = Field(default="", max_length=6000)
    company_preset: str | None = Field(default=None, max_length=60)
    count: int = Field(default=5, ge=1, le=5)


class GenerateQuestionsResponse(BaseModel):
    mode_used: Literal["local", "cloud"]
    source_label: str
    matched_skills: list[str]
    questions: list[CustomQuestion]
