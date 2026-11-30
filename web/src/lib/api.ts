import type {
  ComfortLanguage,
  CompanyPack,
  CustomQuestion,
  GenerateQuestionsRequest,
  GenerateQuestionsResponse,
  HealthResponse,
  SampleId,
  TrackId,
  TracksMap,
  TurnResult,
} from "../types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function buildHeaders(sarvamKey: string | undefined, isJson: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (isJson) headers["Content-Type"] = "application/json";
  const trimmed = (sarvamKey ?? "").trim();
  if (trimmed) headers["X-Sarvam-Key"] = trimmed;
  return headers;
}

async function parseResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      // keep status text fallback
    }
    console.error(`[Vaak API] HTTP ${res.status}: ${detail}`);
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

export async function fetchHealth(sarvamKey = ""): Promise<HealthResponse> {
  const res = await fetch("/api/health", {
    headers: buildHeaders(sarvamKey, false),
  });
  return parseResponse<HealthResponse>(res);
}

export async function fetchTracks(): Promise<TracksMap> {
  const res = await fetch("/api/tracks");
  return parseResponse<TracksMap>(res);
}

export async function fetchCompanies(): Promise<CompanyPack[]> {
  const res = await fetch("/api/companies");
  return parseResponse<CompanyPack[]>(res);
}

export async function generateQuestions(
  payload: GenerateQuestionsRequest,
  sarvamKey = ""
): Promise<GenerateQuestionsResponse> {
  const res = await fetch("/api/questions/generate", {
    method: "POST",
    headers: buildHeaders(sarvamKey, true),
    body: JSON.stringify(payload),
  });
  return parseResponse<GenerateQuestionsResponse>(res);
}

export interface SubmitAnswerArgs {
  endpoint: "/api/turn" | "/api/repeat";
  track: TrackId;
  questionId: string;
  comfortLanguage: ComfortLanguage;
  sarvamKey?: string;
  transcript?: string;
  confidence?: number | null;
  durationSeconds?: number | null;
  sampleId?: SampleId | null;
  wavBlob?: Blob | null;
  preferWavUpload?: boolean;
  customQuestion?: CustomQuestion | null;
}

export async function submitAnswer(args: SubmitAnswerArgs): Promise<TurnResult> {
  const {
    endpoint,
    track,
    questionId,
    comfortLanguage,
    sarvamKey,
    transcript = "",
    confidence = null,
    durationSeconds = null,
    sampleId = null,
    wavBlob = null,
    preferWavUpload = false,
    customQuestion = null,
  } = args;

  if (preferWavUpload && wavBlob && !sampleId) {
    const form = new FormData();
    form.append("track", track);
    form.append("question_id", questionId);
    form.append("comfort_language", comfortLanguage);
    if (transcript.trim()) form.append("transcript", transcript.trim());
    if (confidence !== null) form.append("confidence", String(confidence));
    if (track === "custom" && customQuestion) {
      form.append("custom_question", JSON.stringify(customQuestion));
    }
    form.append("audio", wavBlob, "answer.wav");

    const res = await fetch(endpoint, {
      method: "POST",
      headers: buildHeaders(sarvamKey, false),
      body: form,
    });
    return parseResponse<TurnResult>(res);
  }

  const payload: Record<string, unknown> = {
    track,
    question_id: questionId,
    comfort_language: comfortLanguage,
    transcript: transcript.trim(),
  };
  if (confidence !== null) payload.confidence = confidence;
  if (durationSeconds !== null && durationSeconds > 0) {
    payload.duration_seconds = Math.min(30, Number(durationSeconds.toFixed(2)));
  }
  if (sampleId && endpoint === "/api/turn") {
    payload.sample_id = sampleId;
  }
  if (track === "custom" && customQuestion) {
    payload.custom_question = customQuestion;
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: buildHeaders(sarvamKey, true),
    body: JSON.stringify(payload),
  });
  return parseResponse<TurnResult>(res);
}

const phraseAudioCache = new Map<string, string | null>();
const phraseAudioInFlight = new Map<string, Promise<string | null>>();

export async function fetchPhraseAudio(text: string): Promise<string | null> {
  const key = text.trim();
  if (!key) return null;
  if (phraseAudioCache.has(key)) {
    return phraseAudioCache.get(key) ?? null;
  }
  const existing = phraseAudioInFlight.get(key);
  if (existing) {
    return existing;
  }
  const promise = (async () => {
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: buildHeaders("", true),
        body: JSON.stringify({ text: key.slice(0, 400) }),
      });
      const data = await parseResponse<{ mode_used: string; audio_base64: string | null }>(res);
      const audio = data.audio_base64 ?? null;
      if (audio) {
        phraseAudioCache.set(key, audio);
      }
      return audio;
    } catch {
      return null;
    } finally {
      phraseAudioInFlight.delete(key);
    }
  })();
  phraseAudioInFlight.set(key, promise);
  return promise;
}
