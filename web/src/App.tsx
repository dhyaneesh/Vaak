import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { TopBar } from "./components/TopBar";
import { VoiceSignal, type VoiceSignalHandle } from "./components/VoiceSignal";
import { LevelMeter } from "./components/LevelMeter";
import { BufferRing } from "./components/BufferRing";
import { CodeSwitchedText } from "./components/CodeSwitchedText";
import { AudioReplayCard } from "./components/AudioReplayCard";
import { ShortcutModal } from "./components/ShortcutModal";
import { QuestionSourcePanel } from "./components/QuestionSourcePanel";
import { AnimatedLanguageWord } from "./components/AnimatedLanguageWord";
import { KeytermChecklist } from "./components/KeytermChecklist";
import { ReframeCoachBlock } from "./components/ReframeCoachBlock";
import {
  ApiError,
  fetchCompanies,
  fetchHealth,
  fetchPhraseAudio,
  fetchTracks,
  generateQuestions,
  submitAnswer,
} from "./lib/api";
import { getSampleClips } from "./lib/samples";
import {
  getSpeechRecognitionCtor,
  TranscriptListener,
  VoiceSpeaker,
} from "./lib/speech";
import { playFieldTone } from "./lib/tones";
import { WavRecorder } from "./lib/wavRecorder";
import type {
  ActiveAudioState,
  BannerNotice,
  CalibrationStatus,
  ComfortLanguage,
  CompanyPack,
  CustomQuestion,
  MicCalibrationReport,
  MicMode,
  ModeUsed,
  PlaybackRate,
  SampleClip,
  SessionPhase,
  SourceTab,
  TrackId,
  TrackQuestion,
  TracksMap,
  TurnResult,
} from "./types";

const CALIBRATION_DURATION_MS = 5000;
const CALIBRATION_NOISY_RMS = 0.055; // ≈ -25.2 dBFS sustained ambient noise
const CALIBRATION_HIGH_DBFS = -28;
const CALIBRATION_MODERATE_DBFS = -38;
const BARGE_IN_MIN_DBFS = -27;
const BARGE_IN_NOISE_MARGIN_DB = 8;
const BARGE_IN_VOICE_SECONDS = 0.12;

const FALLBACK_TRACKS: TracksMap = {
  dsa: [
    {
      id: "hash-map",
      question: "How does a hash map look up a key, and what happens when keys collide?",
      keyterms: ["hash function", "bucket", "collision", "chaining", "O(1)"],
    },
  ],
  dbms: [
    {
      id: "acid",
      question: "What does ACID mean for a database transaction?",
      keyterms: ["atomicity", "consistency", "isolation", "durability", "transaction"],
    },
  ],
};

function formatSeconds(sec: number): string {
  const s = Math.min(30, Math.max(0, Math.floor(sec)));
  return `00:${String(s).padStart(2, "0")} / 00:30`;
}

function summarizeFillers(counts: Record<string, number>): { total: number; detail: string } {
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  const detail = entries.map(([w, n]) => `${w}×${n}`).join(", ");
  return { total, detail };
}

const KEYTERM_SYNONYMS: Record<string, string[]> = {
  "hash function": ["hash function", "hashes", "hashing", "hash code"],
  "o(1)": ["o(1)", "constant-time", "constant time", "order 1"],
  "o(log n)": ["o(log n)", "logarithmic", "log n"],
  "o(n log n)": ["o(n log n)", "n log n"],
  collision: ["collision", "collide", "collides"],
  chaining: ["chaining", "probing", "open addressing"],
  fifo: ["fifo", "first in first out", "first-in first-out"],
  lifo: ["lifo", "last in first out", "last-in last-out"],
  "two pointers": ["two pointers", "slow and fast", "tortoise", "floyd"],
};

function matchKeytermsInText(keyterms: string[], text: string) {
  const low = text.toLowerCase();
  return keyterms.map((term) => {
    const norm = term.toLowerCase();
    const aliases = KEYTERM_SYNONYMS[norm] ?? [norm];
    return {
      term,
      hit: aliases.some((alias) => low.includes(alias)),
    };
  });
}

export default function App() {
  const shellRef = useRef<HTMLDivElement>(null);
  const signalRef = useRef<VoiceSignalHandle>(null);
  const transportProgressRef = useRef<HTMLDivElement>(null);
  const recorderRef = useRef<WavRecorder | null>(null);
  const listenerRef = useRef<TranscriptListener | null>(null);
  const speakerRef = useRef<VoiceSpeaker | null>(null);
  const restartListeningRef = useRef<(isRepeat: boolean) => void>(() => {});

  const freezeTimerRef = useRef<number | null>(null);
  const silenceSubmitTimerRef = useRef<number | null>(null);
  const calibrationTimerRef = useRef<number | null>(null);
  const calibrationSamplesRef = useRef<{ dbfs: number; rms: number }[]>([]);
  const calibrationStartedAtRef = useRef(0);
  const calibrationRunIdRef = useRef(0);
  const userPickedMicModeRef = useRef(false);
  const transcriptRef = useRef("");
  const confidenceRef = useRef<number | null>(null);
  const hadSpeechRef = useRef(false);
  const phaseRef = useRef<SessionPhase>("IDLE");
  const isHoldingRef = useRef(false);
  const micModeRef = useRef<MicMode>("vad");

  // App state
  const [tracks, setTracks] = useState<TracksMap>(FALLBACK_TRACKS);
  const [companies, setCompanies] = useState<CompanyPack[]>([]);
  const [sourceTab, setSourceTab] = useState<SourceTab>("dsa");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [comfortLanguage, setComfortLanguage] = useState<ComfortLanguage>("Hindi");
  const [micMode, setMicMode] = useState<MicMode>("vad");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [modeUsed, setModeUsed] = useState<ModeUsed>("local");

  // Independent Company pack vs Custom JD state (browser memory only)
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [jdQuestions, setJdQuestions] = useState<CustomQuestion[]>([]);
  const [jdSourceLabel, setJdSourceLabel] = useState("");
  const [jdMatchedSkills, setJdMatchedSkills] = useState<string[]>([]);
  const [generatingJd, setGeneratingJd] = useState(false);

  // 8-state voice session machine
  const [phase, setPhase] = useState<SessionPhase>("IDLE");
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [manualText, setManualText] = useState("");
  const [dbfs, setDbfs] = useState(-60);
  const [bins, setBins] = useState<number[]>(() => Array(56).fill(0));
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [noisyRoom, setNoisyRoom] = useState(false);
  const [isHolding, setIsHolding] = useState(false);
  const [micTesting, setMicTesting] = useState(false);
  const [micUnavailable, setMicUnavailable] = useState(false);
  const [calibrationStatus, setCalibrationStatus] = useState<CalibrationStatus>("idle");
  const [calibrationProgress, setCalibrationProgress] = useState(0);
  const [calibrationRemaining, setCalibrationRemaining] = useState(5);
  const [calibrationReport, setCalibrationReport] = useState<MicCalibrationReport | null>(null);

  // Turn results & browser-memory Blob replay URLs
  const [firstResult, setFirstResult] = useState<TurnResult | null>(null);
  const [repeatResult, setRepeatResult] = useState<TurnResult | null>(null);
  const [originalAudioUrl, setOriginalAudioUrl] = useState<string | null>(null);
  const [repeatAudioUrl, setRepeatAudioUrl] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState<PlaybackRate>(1.0);
  const [activeAudio, setActiveAudio] = useState<ActiveAudioState>({ role: "idle" });
  const playbackRateRef = useRef<PlaybackRate>(1.0);
  const activeAudioRef = useRef<ActiveAudioState>({ role: "idle" });
  const phraseReqIdRef = useRef(0);

  phaseRef.current = phase;
  isHoldingRef.current = isHolding;
  micModeRef.current = micMode;
  playbackRateRef.current = playbackRate;
  activeAudioRef.current = activeAudio;

  const track: TrackId =
    sourceTab === "dsa" || sourceTab === "dbms" ? sourceTab : "custom";

  const selectedCompanyPack = useMemo(
    () => companies.find((c) => c.id === selectedCompanyId) ?? companies[0] ?? null,
    [companies, selectedCompanyId]
  );

  const activeQuestions: (TrackQuestion | CustomQuestion)[] = useMemo(() => {
    if (sourceTab === "company") {
      return selectedCompanyPack?.questions ?? [];
    }
    if (sourceTab === "jd") {
      return jdQuestions;
    }
    return tracks[sourceTab] ?? FALLBACK_TRACKS[sourceTab];
  }, [jdQuestions, selectedCompanyPack, sourceTab, tracks]);

  const currentQuestion =
    activeQuestions[questionIndex % Math.max(1, activeQuestions.length)] ??
    FALLBACK_TRACKS.dsa[0];

  const activeCustomQuestion: CustomQuestion | null =
    track === "custom" && "rubric" in currentQuestion ? currentQuestion : null;

  const activeTrackLabel =
    sourceTab === "company"
      ? selectedCompanyPack
        ? `${selectedCompanyPack.name} · Usually Asked`
        : "Company"
      : sourceTab === "jd"
      ? jdSourceLabel || "Custom JD"
      : sourceTab.toUpperCase();

  const activeTags =
    sourceTab === "company"
      ? selectedCompanyPack?.tags ?? []
      : sourceTab === "jd"
      ? jdMatchedSkills
      : [];

  const hasSpeechApi = useMemo(
    () => typeof window !== "undefined" && Boolean(getSpeechRecognitionCtor()),
    []
  );

  if (!recorderRef.current) recorderRef.current = new WavRecorder();
  if (!listenerRef.current) listenerRef.current = new TranscriptListener();
  if (!speakerRef.current) speakerRef.current = new VoiceSpeaker();

  const clearTimers = useCallback(() => {
    if (freezeTimerRef.current !== null) {
      window.clearTimeout(freezeTimerRef.current);
      freezeTimerRef.current = null;
    }
    if (silenceSubmitTimerRef.current !== null) {
      window.clearTimeout(silenceSubmitTimerRef.current);
      silenceSubmitTimerRef.current = null;
    }
    if (calibrationTimerRef.current !== null) {
      window.clearInterval(calibrationTimerRef.current);
      calibrationTimerRef.current = null;
    }
  }, []);

  const stopAllAudio = useCallback(() => {
    calibrationRunIdRef.current += 1;
    phraseReqIdRef.current += 1;
    clearTimers();
    speakerRef.current?.stop();
    setActiveAudio({ role: "idle" });
    listenerRef.current?.stop();
    recorderRef.current?.stopImmediate();
    setIsHolding(false);
    setMicTesting(false);
    setCalibrationStatus((prev) => (prev === "testing" ? "idle" : prev));
    setCalibrationProgress(0);
    setDbfs(-60);
    setBins(Array(56).fill(0));
  }, [clearTimers]);

  const stopCoachPlayback = useCallback(() => {
    phraseReqIdRef.current += 1;
    speakerRef.current?.stop();
    setActiveAudio({ role: "idle" });
  }, []);

  const togglePlaybackSpeed = useCallback(() => {
    setPlaybackRate((prev) => (prev === 1.0 ? 0.75 : 1.0));
  }, []);

  const playCoachingSequence = useCallback((result: TurnResult) => {
    const steps = [
      {
        text: result.spoken_reply,
        audioBase64: result.audio_base64,
        rate: 1.0,
        pauseAfterMs: 450,
        onStart: () => setActiveAudio({ role: "coach" }),
        onEnd: () => setActiveAudio({ role: "idle" }),
      },
    ];
    if (result.reframe) {
      steps.push({
        text: result.reframe,
        audioBase64: result.reframe_audio_base64 ?? null,
        rate: playbackRateRef.current,
        pauseAfterMs: 0,
        onStart: () => setActiveAudio({ role: "reframe" }),
        onEnd: () => setActiveAudio({ role: "idle" }),
      });
    }
    void speakerRef.current?.speakSequence(steps);
  }, []);

  const playCoachTip = useCallback(() => {
    if (!firstResult) return;
    void speakerRef.current?.speak(firstResult.spoken_reply, firstResult.audio_base64, {
      rate: 1.0,
      onStart: () => setActiveAudio({ role: "coach" }),
      onEnd: () => setActiveAudio({ role: "idle" }),
    });
  }, [firstResult]);

  const playExactReframe = useCallback(() => {
    const reframeText = firstResult?.reframe ?? firstResult?.spoken_reply;
    if (!reframeText) return;
    void speakerRef.current?.speak(reframeText, firstResult?.reframe_audio_base64, {
      rate: playbackRateRef.current,
      onStart: () => setActiveAudio({ role: "reframe" }),
      onEnd: () => setActiveAudio({ role: "idle" }),
    });
  }, [firstResult]);

  const playSentence = useCallback(async (sentence: string, index: number) => {
    const reqId = ++phraseReqIdRef.current;
    speakerRef.current?.stop();
    setActiveAudio({ role: "sentence", index });
    let audioBase64: string | null = null;
    try {
      audioBase64 = await fetchPhraseAudio(sentence);
    } catch {
      audioBase64 = null;
    }
    if (phraseReqIdRef.current !== reqId || phaseRef.current !== "COACHING") return;
    await speakerRef.current?.speak(sentence, audioBase64, {
      rate: playbackRateRef.current,
      onStart: () => setActiveAudio({ role: "sentence", index }),
      onEnd: () => setActiveAudio({ role: "idle" }),
    });
  }, []);

  const playWord = useCallback(async (word: string) => {
    const reqId = ++phraseReqIdRef.current;
    speakerRef.current?.stop();
    setActiveAudio({ role: "word", word });
    let audioBase64: string | null = null;
    try {
      audioBase64 = await fetchPhraseAudio(word);
    } catch {
      audioBase64 = null;
    }
    if (phraseReqIdRef.current !== reqId || phaseRef.current !== "COACHING") return;
    await speakerRef.current?.speak(word, audioBase64, {
      rate: 0.8,
      onStart: () => setActiveAudio({ role: "word", word }),
      onEnd: () => setActiveAudio({ role: "idle" }),
    });
  }, []);

  const resumeRepeatCapture = useCallback(() => {
    if (phaseRef.current !== "REPEAT_LISTEN") return;
    const prefix = transcriptRef.current.trim();
    listenerRef.current?.start(
      (text, conf) => {
        const combined = prefix ? `${prefix} ${text}`.trim() : text;
        transcriptRef.current = combined;
        confidenceRef.current = conf;
        setLiveTranscript(combined);
        if (combined.trim().length > 0) hadSpeechRef.current = true;
      },
      (errCode) => {
        if (errCode === "not-allowed") setMicUnavailable(true);
      }
    );
    recorderRef.current?.setCapturePcm(micModeRef.current === "vad");
  }, []);

  const playReframeInsideRepeat = useCallback(() => {
    const reframeText = firstResult?.reframe;
    if (!reframeText || phaseRef.current !== "REPEAT_LISTEN") return;

    if (activeAudioRef.current.role === "reframe") {
      speakerRef.current?.stop();
      setActiveAudio({ role: "idle" });
      resumeRepeatCapture();
      return;
    }

    // Pause mic & STT while playing model answer so Vaak never transcribes itself
    if (freezeTimerRef.current !== null) {
      window.clearTimeout(freezeTimerRef.current);
      freezeTimerRef.current = null;
    }
    if (silenceSubmitTimerRef.current !== null) {
      window.clearTimeout(silenceSubmitTimerRef.current);
      silenceSubmitTimerRef.current = null;
    }
    listenerRef.current?.stop();
    recorderRef.current?.setCapturePcm(false);

    void speakerRef.current?.speak(reframeText, firstResult?.reframe_audio_base64, {
      rate: playbackRateRef.current,
      onStart: () => setActiveAudio({ role: "reframe" }),
      onEnd: () => {
        setActiveAudio({ role: "idle" });
        resumeRepeatCapture();
      },
    });
  }, [firstResult, resumeRepeatCapture]);

  // Fetch health + tracks + company packs from relative /api/*
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [health, loadedTracks, loadedCompanies] = await Promise.all([
          fetchHealth(),
          fetchTracks(),
          fetchCompanies(),
        ]);
        if (cancelled) return;
        setModeUsed(health.mode_used);
        setTracks(loadedTracks);
        setCompanies(loadedCompanies);
        if (loadedCompanies.length > 0) {
          setSelectedCompanyId((prev) => prev ?? loadedCompanies[0].id);
        }
      } catch (err) {
        if (cancelled) return;
        const msg =
          err instanceof ApiError
            ? `Backend error (${err.status}): ${err.message}`
            : "Could not reach /api backend. Start FastAPI on port 8000.";
        setNotice({ tone: "error", text: msg });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => () => stopAllAudio(), [stopAllAudio]);

  const replaceOriginalUrl = useCallback((nextUrl: string | null) => {
    setOriginalAudioUrl((prev) => {
      if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  }, []);

  const replaceRepeatUrl = useCallback((nextUrl: string | null) => {
    setRepeatAudioUrl((prev) => {
      if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  }, []);

  // Automatic & manual 5-second Microphone Ambient Noise Calibration
  const runMicCalibration = useCallback(
    async (auto: boolean) => {
      const runId = ++calibrationRunIdRef.current;
      if (calibrationTimerRef.current !== null) {
        window.clearInterval(calibrationTimerRef.current);
        calibrationTimerRef.current = null;
      }
      recorderRef.current?.stopImmediate();

      if (!auto) {
        userPickedMicModeRef.current = false;
        setNotice(null);
      }

      calibrationSamplesRef.current = [];
      setNoisyRoom(false);
      setCalibrationStatus("testing");
      setCalibrationProgress(0);
      setCalibrationRemaining(5);
      setMicTesting(true);

      try {
        await recorderRef.current?.start(
          {
            onFrame: ({ dbfs: levelDb, bins: spectrum, rms }) => {
              if (calibrationRunIdRef.current !== runId) return;
              calibrationSamplesRef.current.push({ dbfs: levelDb, rms });
              setDbfs(levelDb);
              setBins(spectrum);
              setNoisyRoom(rms >= CALIBRATION_NOISY_RMS);
            },
          },
          { capturePcm: false, monitorNoise: false }
        );

        if (calibrationRunIdRef.current !== runId || phaseRef.current !== "IDLE") {
          recorderRef.current?.stopImmediate();
          return;
        }

        setMicUnavailable(false);
        calibrationStartedAtRef.current = performance.now();

        calibrationTimerRef.current = window.setInterval(() => {
          if (calibrationRunIdRef.current !== runId || phaseRef.current !== "IDLE") {
            if (calibrationTimerRef.current !== null) {
              window.clearInterval(calibrationTimerRef.current);
              calibrationTimerRef.current = null;
            }
            return;
          }

          const elapsed = performance.now() - calibrationStartedAtRef.current;
          const progress = Math.min(1, elapsed / CALIBRATION_DURATION_MS);
          const remaining = Math.max(0, Math.ceil((CALIBRATION_DURATION_MS - elapsed) / 1000));
          setCalibrationProgress(progress);
          setCalibrationRemaining(remaining);

          if (elapsed >= CALIBRATION_DURATION_MS) {
            if (calibrationTimerRef.current !== null) {
              window.clearInterval(calibrationTimerRef.current);
              calibrationTimerRef.current = null;
            }
            recorderRef.current?.stopImmediate();
            setMicTesting(false);

            const samples = calibrationSamplesRef.current;
            const count = samples.length;
            const avgDbfs =
              count > 0
                ? samples.reduce((sum, s) => sum + s.dbfs, 0) / count
                : -60;
            const peakDbfs =
              count > 0
                ? samples.reduce((mx, s) => Math.max(mx, s.dbfs), -60)
                : -60;
            const noisyFrames = samples.filter((s) => s.rms >= CALIBRATION_NOISY_RMS).length;
            const noisyRatio = count > 0 ? noisyFrames / count : 0;

            const noiseLevel: MicCalibrationReport["noiseLevel"] =
              avgDbfs >= CALIBRATION_HIGH_DBFS || noisyRatio >= 0.35
                ? "high"
                : avgDbfs >= CALIBRATION_MODERATE_DBFS
                ? "moderate"
                : "low";
            const recommendedMode: MicMode = noiseLevel === "high" ? "hold" : "vad";

            const report: MicCalibrationReport = {
              avgDbfs,
              peakDbfs,
              noiseLevel,
              recommendedMode,
              noisyRatio,
              completedAt: Date.now(),
            };

            setCalibrationReport(report);
            setCalibrationStatus("done");
            setCalibrationProgress(1);
            setCalibrationRemaining(0);
            setNoisyRoom(noiseLevel === "high");
            setDbfs(avgDbfs);

            if (!auto || !userPickedMicModeRef.current) {
              setMicMode(recommendedMode);
            }
            if (!auto) {
              playFieldTone("complete", soundEnabled);
            }
          }
        }, 100);
      } catch {
        if (calibrationRunIdRef.current !== runId) return;
        setMicUnavailable(true);
        setMicTesting(false);
        setCalibrationStatus("blocked");
        setCalibrationProgress(0);
        if (!auto) {
          setNotice({
            tone: "warn",
            text: "We couldn't hear you. Check your microphone.",
          });
          playFieldTone("error", soundEnabled);
        }
      }
    },
    [soundEnabled]
  );

  // Auto-run 5-second microphone calibration on initial Setup load
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (phaseRef.current === "IDLE") {
        void runMicCalibration(true);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
    };
    // Intentionally run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleMicCheck = useCallback(() => {
    if (calibrationStatus === "testing" || micTesting) {
      calibrationRunIdRef.current += 1;
      if (calibrationTimerRef.current !== null) {
        window.clearInterval(calibrationTimerRef.current);
        calibrationTimerRef.current = null;
      }
      recorderRef.current?.stopImmediate();
      setMicTesting(false);
      setCalibrationStatus(calibrationReport ? "done" : "idle");
      setCalibrationProgress(0);
      setDbfs(calibrationReport ? calibrationReport.avgDbfs : -60);
      setBins(Array(56).fill(0));
      setNoisyRoom(calibrationReport?.noiseLevel === "high");
      return;
    }
    void runMicCalibration(false);
  }, [calibrationReport, calibrationStatus, micTesting, runMicCalibration]);

  const handleSelectCompanyPreset = useCallback((pack: CompanyPack) => {
    setSourceTab("company");
    setSelectedCompanyId(pack.id);
    setQuestionIndex(0);
    setNotice(null);
  }, []);

  const handleGenerateFromJd = useCallback(
    async (input: { company: string; role: string; jobDescription: string }) => {
      setGeneratingJd(true);
      setNotice(null);
      try {
        const res = await generateQuestions({
          company: input.company,
          role: input.role,
          job_description: input.jobDescription,
          count: 5,
        });
        setSourceTab("jd");
        setJdQuestions(res.questions);
        setJdSourceLabel(res.source_label);
        setJdMatchedSkills(res.matched_skills);
        setQuestionIndex(0);
        setModeUsed(res.mode_used);
        setNotice({
          tone: "ok",
          text: `Prepared ${res.questions.length} questions for ${res.source_label}.`,
        });
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `Could not generate questions (${err.status}): ${err.message}`
            : "Could not reach /api/questions/generate.";
        setNotice({ tone: "error", text: msg });
        playFieldTone("error", soundEnabled);
      } finally {
        setGeneratingJd(false);
      }
    },
    [soundEnabled]
  );

  // Concept coverage (ONLY displayed AFTER first answer is submitted!)
  const firstKeyterms = useMemo(
    () => matchKeytermsInText(currentQuestion.keyterms, firstResult?.transcript ?? ""),
    [currentQuestion.keyterms, firstResult?.transcript]
  );

  const repeatKeyterms = useMemo(
    () =>
      matchKeytermsInText(
        currentQuestion.keyterms,
        phase === "SCORECARD"
          ? repeatResult?.transcript ?? ""
          : liveTranscript || manualText
      ),
    [currentQuestion.keyterms, liveTranscript, manualText, phase, repeatResult?.transcript]
  );

  const firstCoveredCount = firstKeyterms.filter((k) => k.hit).length;
  const repeatCoveredCount = repeatKeyterms.filter((k) => k.hit).length;

  // Submit captured answer to /api/turn or /api/repeat
  const submitCapturedAnswer = useCallback(
    async (isRepeat: boolean, overrideText?: string) => {
      clearTimers();
      listenerRef.current?.stop();
      const recorded = recorderRef.current?.stopAndEncode() ?? null;
      setIsHolding(false);

      const finalTranscript = (
        overrideText ??
        (transcriptRef.current || manualText)
      ).trim();

      const useCloudWav = modeUsed === "cloud" && Boolean(recorded?.blob) && !overrideText;

      if (!useCloudWav && !finalTranscript) {
        setNotice({
          tone: "warn",
          text: "We couldn't hear you. Speak again or type your answer below.",
        });
        playFieldTone("error", soundEnabled);
        return;
      }

      playFieldTone("stop", soundEnabled);

      setPhase("THINKING");
      setNotice(null);

      try {
        const result = await submitAnswer({
          endpoint: isRepeat ? "/api/repeat" : "/api/turn",
          track,
          questionId: currentQuestion.id,
          comfortLanguage,
          transcript: finalTranscript,
          confidence: confidenceRef.current,
          durationSeconds:
            recorded?.durationSeconds ?? Math.max(3, finalTranscript.split(/\s+/).length / 2),
          wavBlob: recorded?.blob ?? null,
          preferWavUpload: useCloudWav,
          customQuestion: activeCustomQuestion,
        });

        setModeUsed(result.mode_used);
        if (modeUsed === "cloud" && result.mode_used === "local") {
          setNotice({
            tone: "warn",
            text: "Sarvam Cloud was unavailable — evaluated locally instead.",
          });
        }

        // Low-Confidence Retry (no penalty)
        if (result.action === "clarify") {
          if (recorded?.url) URL.revokeObjectURL(recorded.url);
          setNotice({
            tone: "warn",
            text: `No score penalty — ${result.spoken_reply}`,
          });
          const requestId = phraseReqIdRef.current;
          await speakerRef.current?.speak(result.spoken_reply, result.audio_base64);
          if (phraseReqIdRef.current === requestId) restartListeningRef.current(isRepeat);
          return;
        }

        if (isRepeat) replaceRepeatUrl(recorded?.url ?? null);
        else replaceOriginalUrl(recorded?.url ?? null);

        if (isRepeat) {
          setRepeatResult(result);
          setPhase("SCORECARD");
          playFieldTone("complete", soundEnabled);
          speakerRef.current?.speak(result.spoken_reply, result.audio_base64);
        } else {
          setFirstResult(result);
          setPhase("COACHING");
          playFieldTone("coach", soundEnabled);
          playCoachingSequence(result);
        }
      } catch (err) {
        if (recorded?.url) URL.revokeObjectURL(recorded.url);
        const msg =
          err instanceof ApiError
            ? `Evaluation error (${err.status}): ${err.message}`
            : "Could not reach /api. Check your connection.";
        setNotice({ tone: "error", text: msg });
        playFieldTone("error", soundEnabled);
        setPhase(isRepeat ? "REPEAT_LISTEN" : "LISTENING");
      }
    },
    [
      activeCustomQuestion,
      clearTimers,
      comfortLanguage,
      currentQuestion.id,
      manualText,
      modeUsed,
      playCoachingSequence,
      replaceOriginalUrl,
      replaceRepeatUrl,
      soundEnabled,
      track,
    ]
  );

  // Open mic + Web Speech + Hostel Noise & 5s Freeze Nudge
  const beginListening = useCallback(
    async (isRepeat: boolean, activeMicMode: MicMode = micMode) => {
      const listeningPhase = isRepeat ? "REPEAT_LISTEN" : "LISTENING";
      phaseRef.current = listeningPhase;
      stopAllAudio();
      transcriptRef.current = "";
      confidenceRef.current = null;
      hadSpeechRef.current = false;
      setLiveTranscript("");
      setManualText("");
      setElapsedSeconds(0);
      setNoisyRoom(false);
      setMicUnavailable(false);
      setPhase(listeningPhase);

      // Play short rising tone just before opening PCM capture
      playFieldTone("start", soundEnabled);

      // 5s Freeze Nudge (supportive, human wording, never cuts off mic)
      freezeTimerRef.current = window.setTimeout(() => {
        if (
          (phaseRef.current === "LISTENING" || phaseRef.current === "REPEAT_LISTEN") &&
          !hadSpeechRef.current &&
          !transcriptRef.current.trim()
        ) {
          const nudgeMsg = isRepeat
            ? "Take your time. Continue when you're ready."
            : `Take your time. You can answer in ${comfortLanguage} or mix in English.`;
          setNotice({ tone: "ok", text: nudgeMsg });
          speakerRef.current?.speak(nudgeMsg);
        }
      }, 5000);

      const speechStarted = listenerRef.current?.start(
        (text, conf) => {
          transcriptRef.current = text;
          confidenceRef.current = conf;
          setLiveTranscript(text);
          if (text.trim().length > 0) hadSpeechRef.current = true;
        },
        (errCode) => {
          if (errCode === "not-allowed") setMicUnavailable(true);
        }
      );

      try {
        await recorderRef.current?.start(
          {
            onFrame: ({ dbfs: levelDb, bins: spectrum, elapsedSeconds: sec }) => {
              setDbfs(levelDb);
              setBins(spectrum);
              setElapsedSeconds(sec);
            },
            onVoiceActivity: (speaking) => {
              if (speaking) {
                hadSpeechRef.current = true;
                if (silenceSubmitTimerRef.current !== null) {
                  window.clearTimeout(silenceSubmitTimerRef.current);
                  silenceSubmitTimerRef.current = null;
                }
              } else if (
                activeMicMode === "vad" &&
                hadSpeechRef.current &&
                transcriptRef.current.trim().split(/\s+/).length >= 4
              ) {
                if (silenceSubmitTimerRef.current !== null) {
                  window.clearTimeout(silenceSubmitTimerRef.current);
                }
                silenceSubmitTimerRef.current = window.setTimeout(() => {
                  if (
                    phaseRef.current === "LISTENING" ||
                    phaseRef.current === "REPEAT_LISTEN"
                  ) {
                    submitCapturedAnswer(isRepeat);
                  }
                }, 2400);
              }
            },
            onHostelNoise: () => {
              setNoisyRoom(true);
              setMicMode("hold");
              recorderRef.current?.setMonitorNoise(false);
              recorderRef.current?.setCapturePcm(false);
              const verbalAlert =
                "Background noise is high. Switched to Hold-to-speak so room noise won't interrupt you.";
              setNotice({ tone: "warn", text: verbalAlert });
              speakerRef.current?.speak(verbalAlert);
            },
            onMaxDuration: () => {
              submitCapturedAnswer(isRepeat);
            },
          },
          {
            capturePcm: activeMicMode === "vad",
            monitorNoise: activeMicMode === "vad",
            hasWords: () => transcriptRef.current.trim().length > 0,
          }
        );
      } catch {
        setMicUnavailable(true);
        if (!speechStarted) {
          setNotice({
            tone: "warn",
            text: "We couldn't hear you. Check your microphone or type your answer below.",
          });
        }
      }
    },
    [comfortLanguage, micMode, soundEnabled, stopAllAudio, submitCapturedAnswer]
  );

  useEffect(() => {
    restartListeningRef.current = beginListening;
  }, [beginListening]);

  // Start full voice interview: ASKING -> BUFFER_3S -> LISTENING
  const startVoiceInterview = useCallback(async () => {
    if (activeQuestions.length === 0) return;
    stopAllAudio();
    setFirstResult(null);
    setRepeatResult(null);
    replaceOriginalUrl(null);
    replaceRepeatUrl(null);
    setNotice(null);
    setPhase("ASKING");

    await speakerRef.current?.speak(currentQuestion.question);
    if (phaseRef.current === "ASKING") {
      setPhase("BUFFER_3S");
    }
  }, [activeQuestions.length, currentQuestion.question, replaceOriginalUrl, replaceRepeatUrl, stopAllAudio]);

  // Barge-In during ASKING or COACHING
  const handleBargeIn = useCallback(() => {
    const playingPhase = phaseRef.current;
    if (playingPhase !== "ASKING" && playingPhase !== "COACHING") return;
    stopCoachPlayback();
    signalRef.current?.playBargeInCut();
    beginListening(playingPhase === "COACHING");
  }, [beginListening, stopCoachPlayback]);

  const monitoringPlayback =
    phase === "ASKING" || (phase === "COACHING" && activeAudio.role !== "idle");
  const bargeInThreshold = calibrationReport
    ? Math.max(BARGE_IN_MIN_DBFS, calibrationReport.avgDbfs + BARGE_IN_NOISE_MARGIN_DB)
    : BARGE_IN_MIN_DBFS;

  useEffect(() => {
    if (!monitoringPlayback || micMode !== "vad") return;

    const monitor = new WavRecorder();
    let voiceSince: number | null = null;
    const playbackId = phraseReqIdRef.current;
    void monitor.start(
      {
        onFrame: ({ dbfs, elapsedSeconds }) => {
          if (phraseReqIdRef.current !== playbackId) return;
          if (dbfs < bargeInThreshold) {
            voiceSince = null;
            return;
          }
          voiceSince ??= elapsedSeconds;
          if (elapsedSeconds - voiceSince >= BARGE_IN_VOICE_SECONDS) {
            monitor.stopImmediate();
            handleBargeIn();
          }
        },
      },
      { capturePcm: false, monitorNoise: false, noiseSuppression: true }
    ).catch(() => {
      monitor.stopImmediate();
      // Manual interruption remains available if the browser denies microphone access.
    });

    return () => monitor.stopImmediate();
  }, [bargeInThreshold, handleBargeIn, micMode, monitoringPlayback, phase]);

  // Run a bundled clip for the selected comfort language.
  const runBundledSample = useCallback(
    async (clip: SampleClip) => {
      stopAllAudio();
      setSourceTab(clip.track);
      const qIdx = (tracks[clip.track] ?? []).findIndex((q) => q.id === clip.questionId);
      setQuestionIndex(qIdx >= 0 ? qIdx : 0);
      setComfortLanguage(clip.comfortLanguage);
      setFirstResult(null);
      setRepeatResult(null);
      replaceOriginalUrl(clip.url);
      replaceRepeatUrl(null);
      setNotice(null);
      setPhase("THINKING");

      try {
        const result = await submitAnswer({
          endpoint: "/api/turn",
          track: clip.track,
          questionId: clip.questionId,
          comfortLanguage: clip.comfortLanguage,
          sampleId: clip.id,
        });
        setModeUsed(result.mode_used);
        setFirstResult(result);
        setPhase("COACHING");
        playFieldTone("coach", soundEnabled);
        playCoachingSequence(result);
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `Sample turn failed (${err.status}): ${err.message}`
            : "Could not run sample clip against /api/turn.";
        setNotice({ tone: "error", text: msg });
        setPhase("IDLE");
      }
    },
    [playCoachingSequence, replaceOriginalUrl, replaceRepeatUrl, soundEnabled, stopAllAudio, tracks]
  );

  const handleHoldStart = useCallback(() => {
    if (phaseRef.current !== "LISTENING" && phaseRef.current !== "REPEAT_LISTEN") return;
    if (isHoldingRef.current) return;
    stopCoachPlayback();
    setIsHolding(true);
    hadSpeechRef.current = true;
    recorderRef.current?.setCapturePcm(true);
  }, [stopCoachPlayback]);

  const handleHoldEnd = useCallback(() => {
    if (!isHoldingRef.current) return;
    setIsHolding(false);
    submitCapturedAnswer(phaseRef.current === "REPEAT_LISTEN");
  }, [submitCapturedAnswer]);

  const resetToSetup = useCallback(() => {
    stopAllAudio();
    setPhase("IDLE");
    setNotice(null);
  }, [stopAllAudio]);

  const nextQuestion = useCallback(() => {
    stopAllAudio();
    setQuestionIndex((i) => (i + 1) % activeQuestions.length);
    setFirstResult(null);
    setRepeatResult(null);
    replaceOriginalUrl(null);
    replaceRepeatUrl(null);
    setNotice(null);
    setPhase("IDLE");
  }, [activeQuestions.length, replaceOriginalUrl, replaceRepeatUrl, stopAllAudio]);

  // ===========================================================================
  // FULL HARDWARE KEYBOARD SHORTCUT SYSTEM (Space, Hold Space, Esc, R, T, N, ?)
  // ===========================================================================
  useEffect(() => {
    const isTyping = (target: EventTarget | null) => {
      const tag = (target as HTMLElement | null)?.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "?" && !isTyping(e.target)) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if (e.key === "Escape") {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (phaseRef.current !== "IDLE") {
          stopCoachPlayback();
          if (phaseRef.current === "LISTENING" || phaseRef.current === "REPEAT_LISTEN") {
            resetToSetup();
          }
        }
        return;
      }

      if (shortcutsOpen || isTyping(e.target)) return;

      if (e.code === "Space") {
        if ((e.target as HTMLElement | null)?.tagName === "BUTTON") return;
        if (e.repeat) return;
        e.preventDefault();
        const cur = phaseRef.current;
        if (cur === "IDLE") {
          startVoiceInterview();
        } else if (cur === "ASKING" || cur === "COACHING") {
          handleBargeIn();
        } else if (cur === "BUFFER_3S") {
          beginListening(false);
        } else if (cur === "LISTENING" || cur === "REPEAT_LISTEN") {
          if (micModeRef.current === "hold") handleHoldStart();
          else submitCapturedAnswer(cur === "REPEAT_LISTEN");
        }
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === "e" && phaseRef.current === "COACHING" && firstResult) {
        e.preventDefault();
        if (activeAudioRef.current.role === "reframe") stopCoachPlayback();
        else playExactReframe();
      } else if (lower === "e" && phaseRef.current === "REPEAT_LISTEN" && firstResult?.reframe) {
        e.preventDefault();
        playReframeInsideRepeat();
      } else if (
        lower === "s" &&
        (phaseRef.current === "COACHING" || phaseRef.current === "REPEAT_LISTEN")
      ) {
        e.preventDefault();
        togglePlaybackSpeed();
      } else if (lower === "r" && phaseRef.current === "COACHING" && firstResult) {
        e.preventDefault();
        if (activeAudioRef.current.role === "coach") stopCoachPlayback();
        else playCoachTip();
      } else if (lower === "t" && (phaseRef.current === "COACHING" || phaseRef.current === "SCORECARD")) {
        e.preventDefault();
        beginListening(false);
      } else if (lower === "n" && (phaseRef.current === "COACHING" || phaseRef.current === "SCORECARD")) {
        e.preventDefault();
        nextQuestion();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" && micModeRef.current === "hold" && isHoldingRef.current) {
        e.preventDefault();
        handleHoldEnd();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    beginListening,
    firstResult,
    handleBargeIn,
    handleHoldEnd,
    handleHoldStart,
    nextQuestion,
    playCoachTip,
    playExactReframe,
    playReframeInsideRepeat,
    resetToSetup,
    shortcutsOpen,
    startVoiceInterview,
    stopCoachPlayback,
    submitCapturedAnswer,
    togglePlaybackSpeed,
  ]);

  // ===========================================================================
  // GSAP MOTION — Predictable, Hardware-Grade (200-240ms, cubic-bezier feel)
  // ===========================================================================
  useGSAP(
    () => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) return;
      const nodes = shellRef.current?.querySelectorAll("[data-reveal]");
      if (nodes && nodes.length) {
        gsap.from(nodes, {
          autoAlpha: 0,
          y: 8,
          duration: 0.22,
          stagger: 0.03,
          ease: "power2.out",
          clearProps: "transform",
        });
      }
    },
    { scope: shellRef, dependencies: [phase], revertOnUpdate: true }
  );

  // 30-second clip progress rail on Transport Bar (GPU scaleX)
  useEffect(() => {
    const bar = transportProgressRef.current;
    if (!bar) return;
    const active = phase === "LISTENING" || phase === "REPEAT_LISTEN";
    const ratio = active ? Math.max(0, Math.min(1, elapsedSeconds / 30)) : 0;
    gsap.to(bar, {
      scaleX: ratio,
      autoAlpha: active ? 1 : 0,
      duration: active ? 0.14 : 0.18,
      ease: "none",
      overwrite: "auto",
    });
  }, [elapsedSeconds, phase]);

  // Notice entrance
  useGSAP(
    () => {
      if (!notice) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const el = shellRef.current?.querySelector("[data-notice]");
      if (reduced || !el) return;
      gsap.fromTo(
        el,
        { autoAlpha: 0, y: -6 },
        { autoAlpha: 1, y: 0, duration: 0.2, ease: "power2.out", clearProps: "transform" }
      );
    },
    { scope: shellRef, dependencies: [notice?.text] }
  );

  // Derived comparison values for Screen 05
  const take1Acc = firstResult?.accuracy ?? 0;
  const take2Acc = repeatResult?.accuracy ?? take1Acc;
  const take1Wpm = firstResult?.wpm;
  const take2Wpm = repeatResult?.wpm;
  const take1Switch = firstResult?.code_switch_percent ?? 0;
  const take2Switch = repeatResult?.code_switch_percent ?? 0;
  const take1Fillers = summarizeFillers(firstResult?.filler_counts ?? {}).total;
  const take2Fillers = summarizeFillers(repeatResult?.filler_counts ?? {}).total;

  const comparisonHeadline =
    take2Acc > take1Acc || take2Switch < take1Switch
      ? "Clearer on your second take."
      : "Consistent across both takes.";

  const qNumStr = String(questionIndex + 1).padStart(2, "0");
  const qTotalStr = String(activeQuestions.length).padStart(2, "0");

  return (
    <div ref={shellRef} className="field-shell">
      <TopBar
        phase={phase}
        modeUsed={modeUsed}
        soundEnabled={soundEnabled}
        onToggleSound={() => setSoundEnabled((s) => !s)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onReset={resetToSetup}
      />

      <main className="field-body">
        {/* ======================================================= ZONE A: PRIMARY WORKSPACE */}
        <section className="field-workspace" aria-live="polite">
          {/* ------------------------------- SCREEN 01: SETUP */}
          {phase === "IDLE" && (
            <>
              <div data-reveal>
                <div className="tech-label mb-3">V–01 / PRACTICE STUDIO</div>
                <h1 className="font-display m-0 text-[clamp(34px,3.8vw,52px)] leading-[1.08]">
                  Prepare for your next interview.
                </h1>
                <p
                  className="mt-3 mb-0 text-[18px] leading-[1.5]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Speak in{" "}
                  <AnimatedLanguageWord
                    language={comfortLanguage}
                    onCycle={() => {
                      const order: ComfortLanguage[] = ["Hindi", "Tamil", "Telugu"];
                      setComfortLanguage(
                        order[(order.indexOf(comfortLanguage) + 1) % order.length]
                      );
                    }}
                  />{" "}
                  + English. Learn to explain it clearly in English.
                </p>

                {notice && (
                  <div
                    data-notice
                    className={`field-notice mt-4 ${
                      notice.tone === "error"
                        ? "field-notice--danger"
                        : notice.tone === "ok"
                        ? "field-notice--ok"
                        : "field-notice--warn"
                    }`}
                  >
                    {notice.text}
                  </div>
                )}
              </div>

              <div data-reveal className="border-t pt-6" style={{ borderColor: "var(--border)" }}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="tech-label">
                    SESSION QUEUE / {qTotalStr} QUESTIONS · {activeTrackLabel}
                  </span>
                  {activeTags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {activeTags.slice(0, 5).map((skill) => (
                        <span
                          key={skill}
                          className="font-mono-meta rounded-[4px] border px-2 py-0.5 text-[11px]"
                          style={{
                            borderColor: "var(--border)",
                            background: "var(--surface)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {skill}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {activeQuestions.length > 0 ? (
                  <div className="rule-list">
                    {activeQuestions.map((q, idx) => {
                      const selected = idx === questionIndex % activeQuestions.length;
                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => setQuestionIndex(idx)}
                          aria-pressed={selected}
                          className="flex w-full cursor-pointer items-baseline gap-4 border-0 px-3 py-3.5 text-left transition-colors"
                          style={{
                            background: selected ? "var(--surface)" : "transparent",
                            color: selected ? "var(--text-primary)" : "var(--text-secondary)",
                            borderLeft: selected ? "2px solid var(--accent)" : "2px solid transparent",
                          }}
                        >
                          <span
                            className="font-mono-meta flex-none text-[12px]"
                            style={{ color: selected ? "var(--accent)" : "var(--text-muted)" }}
                          >
                            {String(idx + 1).padStart(2, "0")}
                          </span>
                          <span className="text-[16px] leading-[1.45]">{q.question}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    className="rounded-[6px] border px-4 py-6 text-[14px]"
                    style={{
                      borderColor: "var(--border)",
                      background: "var(--panel)",
                      color: "var(--text-muted)",
                    }}
                  >
                    Enter a company, role, or job description on the right to generate tailored interview questions.
                  </div>
                )}
              </div>
            </>
          )}

          {/* ------------------------------- SCREEN 02 & 03: RECORDING / ANALYZING */}
          {(phase === "ASKING" ||
            phase === "BUFFER_3S" ||
            phase === "LISTENING" ||
            phase === "REPEAT_LISTEN" ||
            phase === "THINKING") && (
            <>
              <div data-reveal>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="tech-label" style={{ color: "var(--accent)" }}>
                    {phase === "REPEAT_LISTEN"
                      ? `TAKE 02 / ENGLISH REPEAT · QUESTION ${qNumStr} OF ${qTotalStr}`
                      : phase === "THINKING"
                      ? `TAKE 01 / PROCESSING · QUESTION ${qNumStr} OF ${qTotalStr}`
                      : `${activeTrackLabel} / QUESTION ${qNumStr} OF ${qTotalStr}`}
                  </span>
                  <span className="font-mono-meta text-[12px]" style={{ color: "var(--text-muted)" }}>
                    {formatSeconds(elapsedSeconds)}
                  </span>
                </div>

                <h1 className="font-display m-0 text-[clamp(26px,3.1vw,40px)] leading-[1.18]">
                  {phase === "THINKING"
                    ? "Analyzing your answer."
                    : phase === "REPEAT_LISTEN" && firstResult?.reframe
                    ? firstResult.reframe
                    : currentQuestion.question}
                </h1>

                {phase !== "THINKING" && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5">
                    <p className="m-0 text-[15px]" style={{ color: "var(--text-secondary)" }}>
                      {phase === "REPEAT_LISTEN"
                        ? "Repeat this explanation aloud in English."
                        : `Speak naturally in ${comfortLanguage} or English.`}
                    </p>

                    {phase === "REPEAT_LISTEN" && firstResult?.reframe && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={togglePlaybackSpeed}
                          aria-pressed={playbackRate === 0.75}
                          className="btn-inst btn-inst--secondary !min-h-[32px] !px-2.5 font-mono-meta !text-[12px]"
                          style={
                            playbackRate === 0.75
                              ? {
                                  borderColor: "var(--accent)",
                                  background: "var(--surface-raised)",
                                  color: "var(--accent)",
                                }
                              : undefined
                          }
                          data-testid="repeat-speed-toggle-btn"
                        >
                          {playbackRate === 0.75 ? "0.75× Slow" : "1.0× Normal"}
                          <kbd className="keycap !hidden sm:!inline-flex ml-1">S</kbd>
                        </button>
                        <button
                          type="button"
                          onClick={playReframeInsideRepeat}
                          className="btn-inst btn-inst--secondary !min-h-[32px] !px-3 !text-[13px]"
                          style={{
                            borderColor: "var(--accent)",
                            background:
                              activeAudio.role === "reframe"
                                ? "var(--accent-surface)"
                                : "transparent",
                            color: "var(--text-primary)",
                          }}
                          data-testid="repeat-hear-answer-btn"
                        >
                          {activeAudio.role === "reframe" ? "Stop" : "Hear answer"}
                          <kbd className="keycap !hidden sm:!inline-flex ml-1">E</kbd>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {phase === "BUFFER_3S" && (
                  <div className="mt-5">
                    <BufferRing onComplete={() => beginListening(false)} />
                  </div>
                )}

                {notice && (
                  <div
                    data-notice
                    className={`field-notice mt-4 ${
                      notice.tone === "error"
                        ? "field-notice--danger"
                        : notice.tone === "ok"
                        ? "field-notice--ok"
                        : "field-notice--warn"
                    }`}
                  >
                    {notice.text}
                  </div>
                )}
              </div>

              {/* Signature Vaak Signal — stays stable across Listening & Processing */}
              <div data-reveal>
                <VoiceSignal
                  ref={signalRef}
                  phase={phase}
                  bins={bins}
                  noisy={noisyRoom}
                  height={120}
                />
              </div>

              {/* Live Transcript (only during listening/repeat or when words exist) */}
              {phase !== "THINKING" && (
                <div
                  data-reveal
                  className="border-t pt-5"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div className="tech-label mb-2">TRANSCRIPT</div>
                  <p className="m-0 text-[18px] leading-[1.65]">
                    {liveTranscript ? (
                      liveTranscript
                    ) : (
                      <span style={{ color: "var(--text-muted)" }}>
                        {phase === "ASKING"
                          ? "Listening to prompt…"
                          : phase === "BUFFER_3S"
                          ? "Ready…"
                          : micMode === "hold"
                          ? "Hold Space or the record button while speaking."
                          : "Listening…"}
                      </span>
                    )}
                  </p>

                  {(phase === "LISTENING" || phase === "REPEAT_LISTEN") &&
                    (micUnavailable || !hasSpeechApi || phase === "REPEAT_LISTEN") && (
                      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                        <input
                          id="manual-transcript"
                          aria-label="Answer transcript"
                          type="text"
                          value={manualText}
                          onChange={(e) => setManualText(e.target.value)}
                          placeholder="Type answer…"
                          className="h-11 flex-1 rounded-[6px] border px-3 text-[15px]"
                          style={{
                            borderColor: "var(--border-strong)",
                            background: "var(--panel)",
                            color: "var(--text-primary)",
                          }}
                        />
                        {phase === "REPEAT_LISTEN" && firstResult?.reframe && (
                          <button
                            type="button"
                            className="btn-inst btn-inst--secondary !text-[13px]"
                            onClick={() => submitCapturedAnswer(true, firstResult.reframe ?? "")}
                          >
                            Use reframe
                          </button>
                        )}
                      </div>
                    )}
                </div>
              )}
            </>
          )}

          {/* ------------------------------- SCREEN 04: COACHING */}
          {phase === "COACHING" && firstResult && (
            <>
              <div data-reveal>
                <div className="tech-label mb-3" style={{ color: "var(--success)" }}>
                  TAKE 01 COMPLETE
                </div>
                <div
                  className="grid grid-cols-3 gap-4 border-y py-5"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div className="flex flex-col justify-between gap-2">
                    <div className="tech-label">TECHNICAL ACCURACY</div>
                    <div className="font-mono-meta text-[clamp(24px,2.4vw,30px)] font-medium leading-none">
                      {take1Acc.toFixed(1)}
                      <span className="text-[14px] font-normal" style={{ color: "var(--text-muted)" }}>
                        /10
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-col justify-between gap-2">
                    <div className="tech-label">CONCEPT COVERAGE</div>
                    <div className="font-mono-meta text-[clamp(24px,2.4vw,30px)] font-medium leading-none">
                      {firstCoveredCount}
                      <span className="text-[14px] font-normal" style={{ color: "var(--text-muted)" }}>
                        /{firstKeyterms.length}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-col justify-between gap-2">
                    <div className="tech-label">SPEECH PACE</div>
                    <div className="font-mono-meta text-[clamp(24px,2.4vw,30px)] font-medium leading-none">
                      {take1Wpm ?? "—"}
                      {take1Wpm && (
                        <span className="ml-1 text-[12px] font-normal" style={{ color: "var(--text-muted)" }}>
                          WPM
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {notice && (
                  <div data-notice className="field-notice field-notice--warn mt-4">
                    {notice.text}
                  </div>
                )}
              </div>

              <div data-reveal>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="tech-label">01 / YOUR ANSWER</span>
                  {take1Switch > 0 && (
                    <span className="font-mono-meta text-[11px]" style={{ color: "var(--text-muted)" }}>
                      You used {comfortLanguage} and English ({take1Switch}%)
                    </span>
                  )}
                </div>
                <CodeSwitchedText
                  text={firstResult.transcript}
                  tokens={firstResult.code_switched_tokens}
                  muted
                />
              </div>

              <ReframeCoachBlock
                spokenReply={firstResult.spoken_reply}
                reframe={firstResult.reframe ?? firstResult.spoken_reply}
                playbackRate={playbackRate}
                activeAudio={activeAudio}
                onToggleSpeed={togglePlaybackSpeed}
                onPlayCoachTip={playCoachTip}
                onPlayReframe={playExactReframe}
                onPlaySentence={playSentence}
                onPlayWord={playWord}
                onStopAudio={stopCoachPlayback}
              />
            </>
          )}

          {/* ------------------------------- SCREEN 05: TAKE COMPARISON (SCORECARD) */}
          {phase === "SCORECARD" && (
            <>
              <div data-reveal>
                <div className="tech-label mb-2" style={{ color: "var(--success)" }}>
                  QUESTION {qNumStr} / TAKE COMPARISON
                </div>
                <h2 className="font-display m-0 text-[clamp(26px,3vw,36px)] leading-[1.14]">
                  {comparisonHeadline}
                </h2>
              </div>

              {/* Clean First Take vs Second Take Hairline Comparison Table */}
              <div data-reveal className="border-t" style={{ borderColor: "var(--border)" }}>
                <div
                  className="grid grid-cols-[1fr_auto_auto] gap-6 py-2.5 tech-label"
                  style={{ borderBottom: "1px solid var(--border)" }}
                >
                  <span>METRIC</span>
                  <span className="w-[88px] text-right">FIRST TAKE</span>
                  <span className="w-[88px] text-right" style={{ color: "var(--accent)" }}>
                    SECOND TAKE
                  </span>
                </div>
                <div className="rule-list text-[14px]">
                  <div className="grid grid-cols-[1fr_auto_auto] items-center gap-6 py-3">
                    <span style={{ color: "var(--text-secondary)" }}>Technical accuracy</span>
                    <span className="font-mono-meta w-[88px] text-right" style={{ color: "var(--text-muted)" }}>
                      {take1Acc.toFixed(1)}/10
                    </span>
                    <span className="font-mono-meta w-[88px] text-right font-medium">
                      {take2Acc.toFixed(1)}/10
                    </span>
                  </div>
                  <div className="grid grid-cols-[1fr_auto_auto] items-center gap-6 py-3">
                    <span style={{ color: "var(--text-secondary)" }}>Concept coverage</span>
                    <span className="font-mono-meta w-[88px] text-right" style={{ color: "var(--text-muted)" }}>
                      {firstCoveredCount}/{firstKeyterms.length}
                    </span>
                    <span className="font-mono-meta w-[88px] text-right font-medium">
                      {repeatCoveredCount}/{repeatKeyterms.length}
                    </span>
                  </div>
                  <div className="grid grid-cols-[1fr_auto_auto] items-center gap-6 py-3">
                    <span style={{ color: "var(--text-secondary)" }}>Code-switching</span>
                    <span className="font-mono-meta w-[88px] text-right" style={{ color: "var(--text-muted)" }}>
                      {take1Switch.toFixed(0)}%
                    </span>
                    <span
                      className="font-mono-meta w-[88px] text-right font-medium"
                      style={{ color: take2Switch < take1Switch ? "var(--success)" : "var(--text-primary)" }}
                    >
                      {take2Switch.toFixed(0)}%
                    </span>
                  </div>
                  <div className="grid grid-cols-[1fr_auto_auto] items-center gap-6 py-3">
                    <span style={{ color: "var(--text-secondary)" }}>Speech pace</span>
                    <span className="font-mono-meta w-[88px] text-right" style={{ color: "var(--text-muted)" }}>
                      {take1Wpm ? `${take1Wpm} WPM` : "—"}
                    </span>
                    <span className="font-mono-meta w-[88px] text-right font-medium">
                      {take2Wpm ? `${take2Wpm} WPM` : "—"}
                    </span>
                  </div>
                  <div className="grid grid-cols-[1fr_auto_auto] items-center gap-6 py-3">
                    <span style={{ color: "var(--text-secondary)" }}>Filler words</span>
                    <span className="font-mono-meta w-[88px] text-right" style={{ color: "var(--text-muted)" }}>
                      {take1Fillers}
                    </span>
                    <span className="font-mono-meta w-[88px] text-right font-medium">
                      {take2Fillers}
                    </span>
                  </div>
                </div>
              </div>

              {/* Side-by-Side Audio Replays (Original vs Repeated English) */}
              <div data-reveal className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2">
                <AudioReplayCard
                  label="TAKE 01 / ORIGINAL"
                  transcript={firstResult?.transcript ?? ""}
                  audioUrl={originalAudioUrl}
                />
                <AudioReplayCard
                  label="TAKE 02 / ENGLISH REPEAT"
                  transcript={repeatResult?.transcript ?? ""}
                  audioUrl={repeatAudioUrl}
                  accent
                />
              </div>

              {(repeatResult?.follow_up ?? firstResult?.follow_up) && (
                <div
                  data-reveal
                  className="border-t pt-5"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div className="tech-label mb-1.5">FOLLOW-UP QUESTION</div>
                  <div className="text-[17px]">
                    {repeatResult?.follow_up ?? firstResult?.follow_up}
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        {/* ======================================================= ZONE B: INSPECTOR */}
        <aside className="field-inspector" aria-label="Instrument controls and signal telemetry">
          {phase === "IDLE" && (
            <>
              <QuestionSourcePanel
                sourceTab={sourceTab}
                companies={companies}
                selectedCompanyId={selectedCompanyId}
                generating={generatingJd}
                onSelectSource={(nextTab) => {
                  setSourceTab(nextTab);
                  setQuestionIndex(0);
                  setNotice(null);
                }}
                onSelectCompanyPreset={handleSelectCompanyPreset}
                onGenerateFromJd={handleGenerateFromJd}
              />

              <div>
                <div className="tech-label mb-2">02 / LANGUAGE</div>
                <div className="seg-bar grid-cols-3">
                  {(["Hindi", "Tamil", "Telugu"] as ComfortLanguage[]).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      className="seg-item"
                      aria-pressed={comfortLanguage === lang}
                      onClick={() => setComfortLanguage(lang)}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="tech-label mb-2">03 / INPUT</div>
                <div className="seg-bar grid-cols-2">
                  <button
                    type="button"
                    className="seg-item"
                    aria-pressed={micMode === "vad"}
                    onClick={() => {
                      userPickedMicModeRef.current = true;
                      setMicMode("vad");
                    }}
                  >
                    Hands-free
                  </button>
                  <button
                    type="button"
                    className="seg-item"
                    aria-pressed={micMode === "hold"}
                    onClick={() => {
                      userPickedMicModeRef.current = true;
                      setMicMode("hold");
                    }}
                  >
                    Hold-to-speak
                  </button>
                </div>
              </div>

              <button
                type="button"
                disabled={activeQuestions.length === 0}
                className="btn-inst btn-inst--primary w-full !min-h-[46px] !text-[15px]"
                onClick={startVoiceInterview}
              >
                Start session
              </button>

              <div className="border-t pt-5" style={{ borderColor: "var(--border)" }}>
                <LevelMeter
                  dbfs={dbfs}
                  active={micTesting}
                  noisy={noisyRoom}
                  micMode={micMode}
                  onToggleTest={toggleMicCheck}
                  testing={micTesting}
                  calibrationStatus={calibrationStatus}
                  calibrationProgress={calibrationProgress}
                  calibrationRemaining={calibrationRemaining}
                  calibrationReport={calibrationReport}
                />
              </div>

              <div className="border-t pt-4" style={{ borderColor: "var(--border)" }}>
                <button
                  type="button"
                  aria-expanded={samplesOpen}
                  onClick={() => setSamplesOpen((v) => !v)}
                  className="btn-inst btn-inst--ghost w-full !justify-between !px-0 font-mono-meta !text-[11px] tracking-[0.06em]"
                >
                  <span>TRY A SAMPLE (3 CLIPS)</span>
                  <span>{samplesOpen ? "−" : "+"}</span>
                </button>
                {samplesOpen && (
                  <div className="mt-2.5 flex flex-col gap-1.5">
                    {getSampleClips(comfortLanguage).map((clip) => (
                      <button
                        key={clip.id}
                        type="button"
                        onClick={() => runBundledSample(clip)}
                        className="btn-inst btn-inst--secondary w-full !min-h-[38px] !justify-between !px-3 !text-[13px]"
                      >
                        <span>{clip.title}</span>
                        <span
                          className="font-mono-meta text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {clip.languageCode.toUpperCase()} · {Math.round(clip.durationSeconds)}s
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Active recording / processing: ONLY digital dBFS meter (zero spoilers!) */}
          {(phase === "ASKING" ||
            phase === "BUFFER_3S" ||
            phase === "LISTENING" ||
            phase === "THINKING") && (
            <LevelMeter
              dbfs={dbfs}
              active={phase === "LISTENING"}
              noisy={noisyRoom}
              micMode={micMode}
            />
          )}

          {/* Repeat listening: dBFS meter + concept coverage guide */}
          {phase === "REPEAT_LISTEN" && (
            <>
              <LevelMeter
                dbfs={dbfs}
                active={true}
                noisy={noisyRoom}
                micMode={micMode}
              />
              <div className="border-t pt-5" style={{ borderColor: "var(--border)" }}>
                <div className="mb-2 flex items-center justify-between">
                  <span className="tech-label">CONCEPT COVERAGE</span>
                  <span className="font-mono-meta text-[12px]" style={{ color: "var(--text-secondary)" }}>
                    {repeatCoveredCount} / {repeatKeyterms.length}
                  </span>
                </div>
                <KeytermChecklist
                  items={repeatKeyterms}
                  questionId={`${currentQuestion.id}-repeat`}
                  unhitLabel="Concept to include"
                />
              </div>
            </>
          )}

          {/* Coaching Inspector: Compact Coach Signal + Concept Coverage */}
          {phase === "COACHING" && firstResult && (
            <>
              <VoiceSignal
                phase={activeAudio.role !== "idle" ? "COACHING" : "IDLE"}
                bins={bins}
                height={64}
                compact
              />
              <div className="border-t pt-5" style={{ borderColor: "var(--border)" }}>
                <div className="mb-2 flex items-center justify-between">
                  <span className="tech-label">CONCEPT COVERAGE</span>
                  <span className="font-mono-meta text-[12px]" style={{ color: "var(--text-secondary)" }}>
                    {firstCoveredCount} / {firstKeyterms.length}
                  </span>
                </div>
                <KeytermChecklist
                  items={firstKeyterms}
                  questionId={`${currentQuestion.id}-coach`}
                  unhitLabel="Concept to include"
                />
              </div>
            </>
          )}

          {/* Scorecard Inspector: Final Concept Coverage */}
          {phase === "SCORECARD" && (
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="tech-label">TAKE 02 / CONCEPT COVERAGE</span>
                <span className="font-mono-meta text-[12px]" style={{ color: "var(--success)" }}>
                  {repeatCoveredCount} / {repeatKeyterms.length}
                </span>
              </div>
              <KeytermChecklist
                items={repeatKeyterms}
                questionId={`${currentQuestion.id}-score`}
                unhitLabel="Needs detail"
              />
            </div>
          )}
        </aside>
      </main>

      {/* ======================================================= ZONE D: TRANSPORT BAR */}
      {phase !== "IDLE" && (
        <footer className="field-transport">
          <div ref={transportProgressRef} className="transport-progress" aria-hidden="true" />

          <div className="flex items-center gap-3 font-mono-meta text-[12px]" style={{ color: "var(--text-muted)" }}>
            <span>
              {activeTrackLabel} · {comfortLanguage}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {phase === "ASKING" && (
              <button
                type="button"
                className="btn-inst btn-inst--primary"
                onClick={handleBargeIn}
              >
                Barge in <kbd className="keycap !hidden sm:!inline-flex !bg-black/20 !text-[#111110] !border-black/25">Space</kbd>
              </button>
            )}

            {phase === "BUFFER_3S" && (
              <button
                type="button"
                className="btn-inst btn-inst--primary"
                onClick={() => beginListening(false)}
              >
                Start now <kbd className="keycap !hidden sm:!inline-flex !bg-black/20 !text-[#111110] !border-black/25">Space</kbd>
              </button>
            )}

            {(phase === "LISTENING" || phase === "REPEAT_LISTEN") &&
              (micMode === "hold" && !micUnavailable ? (
                <button
                  type="button"
                  className={isHolding ? "btn-inst btn-inst--record" : "btn-inst btn-inst--primary"}
                  onPointerDown={handleHoldStart}
                  onPointerUp={handleHoldEnd}
                  onPointerLeave={handleHoldEnd}
                >
                  {isHolding ? "Release to finish" : "Hold to speak"}{" "}
                  <kbd className="keycap !hidden sm:!inline-flex !bg-black/20 !text-[#111110] !border-black/25">Space</kbd>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-inst btn-inst--record"
                  onClick={() => submitCapturedAnswer(phase === "REPEAT_LISTEN")}
                >
                  Finish answer <kbd className="keycap !hidden sm:!inline-flex !bg-black/20 !text-[#111110] !border-black/25">Space</kbd>
                </button>
              ))}

            {phase === "THINKING" && (
              <button type="button" className="btn-inst btn-inst--secondary" disabled>
                Processing…
              </button>
            )}

            {phase === "COACHING" && (
              <button
                type="button"
                className="btn-inst btn-inst--primary"
                onClick={handleBargeIn}
              >
                Repeat in English <kbd className="keycap !hidden sm:!inline-flex !bg-black/20 !text-[#111110] !border-black/25">Space</kbd>
              </button>
            )}

            {phase === "SCORECARD" && (
              <button
                type="button"
                className="btn-inst btn-inst--primary"
                onClick={nextQuestion}
              >
                Continue to question {String(((questionIndex + 1) % activeQuestions.length) + 1).padStart(2, "0")}
              </button>
            )}
          </div>

          <div className="flex items-center justify-start gap-2 md:justify-end">
            {phase === "COACHING" ? (
              <button
                type="button"
                className="btn-inst btn-inst--secondary !min-h-[36px] !px-3 !text-[13px]"
                onClick={() => beginListening(false)}
              >
                Try again
              </button>
            ) : (
              <button
                type="button"
                className="btn-inst btn-inst--secondary !min-h-[36px] !px-3 !text-[13px]"
                onClick={resetToSetup}
              >
                Setup
              </button>
            )}
          </div>
        </footer>
      )}

      <ShortcutModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
