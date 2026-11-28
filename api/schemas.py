from typing import Literal

from pydantic import BaseModel, Field


class Answer(BaseModel):
    track: Literal["dsa", "dbms"]
    question_id: str = Field(min_length=1, max_length=60)
    transcript: str = Field(default="", max_length=3000)
    confidence: float | None = Field(default=None, ge=0, le=1)
    duration_seconds: float | None = Field(default=None, gt=0, le=30)
    sample_id: Literal["hash-map-hi", "binary-search-ta", "acid-hi"] | None = None
    comfort_language: Literal["Hindi", "Tamil", "Telugu"] = "Hindi"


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
