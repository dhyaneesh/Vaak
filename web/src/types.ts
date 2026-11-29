export type TrackId = "dsa" | "dbms" | "custom";
export type SourceTab = "dsa" | "dbms" | "company" | "jd";
export type CoreTrackId = "dsa" | "dbms";
export type ComfortLanguage = "Hindi" | "Tamil" | "Telugu";
export type MicMode = "vad" | "hold";
export type SampleLanguageCode = "hi" | "ta" | "te";
export type SampleTopic = "hash-map" | "binary-search" | "acid";
export type SampleId = `${SampleTopic}-${SampleLanguageCode}`;
export type ModeUsed = "local" | "cloud";

export type SessionPhase =
  | "IDLE"
  | "ASKING"
  | "BUFFER_3S"
  | "LISTENING"
  | "THINKING"
  | "COACHING"
  | "REPEAT_LISTEN"
  | "SCORECARD";

export interface TrackQuestion {
  id: string;
  question: string;
  keyterms: string[];
}

export interface CustomQuestion extends TrackQuestion {
  rubric: string[][];
  ideal_reframe: string;
  follow_up: string;
  matched_reason?: string | null;
}

export interface CompanyPack {
  id: string;
  name: string;
  focus: string;
  tags: string[];
  questions: CustomQuestion[];
}

export interface GenerateQuestionsRequest {
  company?: string;
  role?: string;
  job_description?: string;
  company_preset?: string | null;
  count?: number;
}

export interface GenerateQuestionsResponse {
  mode_used: ModeUsed;
  source_label: string;
  matched_skills: string[];
  questions: CustomQuestion[];
}

export type TracksMap = Record<CoreTrackId, TrackQuestion[]>;

export interface HealthResponse {
  status: string;
  mode_used: ModeUsed;
}

export interface TurnResult {
  action: "evaluate" | "clarify";
  mode_used: ModeUsed;
  transcript: string;
  accuracy: number | null;
  code_switched_tokens: string[];
  code_switch_percent: number | null;
  filler_counts: Record<string, number>;
  wpm: number | null;
  reframe: string | null;
  follow_up: string | null;
  spoken_reply: string;
  audio_base64: string | null;
  reframe_audio_base64?: string | null;
}

export type PlaybackRate = 0.75 | 1.0;

export type ActiveAudioState =
  | { role: "idle" }
  | { role: "coach" }
  | { role: "reframe" }
  | { role: "sentence"; index: number }
  | { role: "word"; word: string };

export interface SampleClip {
  id: SampleId;
  track: CoreTrackId;
  questionId: SampleTopic;
  comfortLanguage: ComfortLanguage;
  languageCode: SampleLanguageCode;
  title: string;
  durationSeconds: number;
  url: string;
}

export interface BannerNotice {
  tone: "warn" | "ok" | "error";
  text: string;
}

export type CalibrationStatus = "idle" | "testing" | "done" | "blocked";

export interface MicCalibrationReport {
  avgDbfs: number;
  peakDbfs: number;
  noiseLevel: "low" | "moderate" | "high";
  recommendedMode: MicMode;
  noisyRatio: number;
  completedAt: number;
}
