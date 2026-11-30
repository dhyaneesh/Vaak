import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { TopBar } from "./components/TopBar";
import { VoiceSignal, type VoiceSignalHandle } from "./components/VoiceSignal";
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
import { SarvamStreamClient } from "./lib/sarvamStream";
import { WavRecorder } from "./lib/wavRecorder";
import type {
  ActiveAudioState,
  BannerNotice,
  ComfortLanguage,
  CompanyPack,
  CustomQuestion,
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

const BARGE_IN_MIN_DBFS = -27;
const BARGE_IN_VOICE_SECONDS = 0.14;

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
  const streamRef = useRef<SarvamStreamClient | null>(null);
  const speakerRef = useRef<VoiceSpeaker | null>(null);
  const restartListeningRef = useRef<(isRepeat: boolean) => void>(() => {});

  const freezeTimerRef = useRef<number | null>(null);
  const silenceSubmitTimerRef = useRef<number | null>(null);
  const transcriptRef = useRef("");
  const confidenceRef = useRef<number | null>(null);
  const hadSpeechRef = useRef(false);
  const speechStartedAtRef = useRef<number | null>(null);
  const phaseRef = useRef<SessionPhase>("IDLE");

  // App state
  const [tracks, setTracks] = useState<TracksMap>(FALLBACK_TRACKS);
  const [companies, setCompanies] = useState<CompanyPack[]>([]);
  const [sourceTab, setSourceTab] = useState<SourceTab>("dsa");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [comfortLanguage, setComfortLanguage] = useState<ComfortLanguage>("Hindi");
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
  const [submittingRepeat, setSubmittingRepeat] = useState(false);
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [manualText, setManualText] = useState("");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const lastElapsedIntRef = useRef(0);
  const [noisyRoom, setNoisyRoom] = useState(false);
  const [micUnavailable, setMicUnavailable] = useState(false);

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
  if (!streamRef.current) streamRef.current = new SarvamStreamClient();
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
  }, []);

  const stopAllAudio = useCallback(() => {
    phraseReqIdRef.current += 1;
    clearTimers();
    speakerRef.current?.stop();
    setActiveAudio({ role: "idle" });
    listenerRef.current?.stop();
    streamRef.current?.close();
    recorderRef.current?.stopImmediate();
    signalRef.current?.updateBins([]);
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
    const hasReframe = Boolean(result.reframe);
    const steps = [
      {
        text: result.spoken_reply,
        audioBase64: result.audio_base64,
        rate: 1.0,
        pauseAfterMs: 450,
        onStart: () => setActiveAudio({ role: "coach" }),
        onEnd: () => setActiveAudio({ role: hasReframe ? "pause" : "idle" }),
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
    if (!streamRef.current?.isReady) {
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
    }
    recorderRef.current?.setCapturePcm(true);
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

  // Prefetch TTS audio for the active question while on Setup so Start plays immediately in the coach's voice.
  useEffect(() => {
    if (phase !== "IDLE" || activeQuestions.length === 0) return;
    const text = currentQuestion.question.trim();
    if (!text) return;
    const timer = window.setTimeout(() => {
      void fetchPhraseAudio(text);
    }, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeQuestions.length, currentQuestion.question, phase]);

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

      const streamedText = overrideText
        ? ""
        : (await streamRef.current?.flushAndClose(550)) ?? "";

      const finalTranscript = (
        overrideText ??
        (streamedText || transcriptRef.current || manualText)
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

      setSubmittingRepeat(isRepeat);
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

  // Open mic + RNNoise + Silero VAD v5 + Sarvam Realtime STT (Cloud) / Web Speech (Local)
  const beginListening = useCallback(
    async (isRepeat: boolean) => {
      const listeningPhase = isRepeat ? "REPEAT_LISTEN" : "LISTENING";
      phaseRef.current = listeningPhase;
      stopAllAudio();
      transcriptRef.current = "";
      confidenceRef.current = null;
      hadSpeechRef.current = false;
      speechStartedAtRef.current = null;
      setLiveTranscript("");
      setManualText("");
      lastElapsedIntRef.current = 0;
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
          const reqId = ++phraseReqIdRef.current;
          void fetchPhraseAudio(nudgeMsg).then((audioBase64) => {
            if (
              phraseReqIdRef.current !== reqId ||
              (phaseRef.current !== "LISTENING" && phaseRef.current !== "REPEAT_LISTEN") ||
              hadSpeechRef.current ||
              transcriptRef.current.trim()
            ) {
              return;
            }
            void speakerRef.current?.speak(nudgeMsg, audioBase64);
          });
        }
      }, 5000);

      let browserSpeechStarted = false;
      const startBrowserSpeechFallback = () => {
        if (browserSpeechStarted) return;
        if (phaseRef.current !== listeningPhase) return;
        browserSpeechStarted = Boolean(
          listenerRef.current?.start(
            (text, conf) => {
              transcriptRef.current = text;
              confidenceRef.current = conf;
              setLiveTranscript(text);
              if (text.trim().length > 0) hadSpeechRef.current = true;
            },
            (errCode) => {
              if (errCode === "not-allowed") setMicUnavailable(true);
            }
          )
        );
      };

      if (modeUsed === "cloud") {
        streamRef.current?.connect(
          { comfortLanguage, isRepeat },
          {
            onReady: () => {
              listenerRef.current?.stop();
            },
            onTranscript: (fullText) => {
              if (phaseRef.current !== listeningPhase) return;
              transcriptRef.current = fullText;
              confidenceRef.current = 0.95;
              setLiveTranscript(fullText);
              if (fullText.trim().length > 0) hadSpeechRef.current = true;
            },
            onUnavailable: () => {
              startBrowserSpeechFallback();
            },
          }
        );
      } else {
        startBrowserSpeechFallback();
      }

      const scheduleHandsFreeSubmit = (delayMs: number) => {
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
        }, delayMs);
      };

      try {
        await recorderRef.current?.start(
          {
            onFrame: ({
              bins: spectrum,
              elapsedSeconds: sec,
            }) => {
              signalRef.current?.updateBins(spectrum);
              const bar = transportProgressRef.current;
              if (bar) {
                gsap.set(bar, {
                  scaleX: Math.max(0, Math.min(1, sec / 30)),
                  autoAlpha: 1,
                });
              }
              const secInt = Math.floor(sec);
              if (secInt !== lastElapsedIntRef.current) {
                lastElapsedIntRef.current = secInt;
                setElapsedSeconds(secInt);
              }
            },
            onPcm16kChunk: (pcm16) => {
              streamRef.current?.sendPcm(pcm16);
            },
            onVoiceActivity: (speaking) => {
              if (speaking) {
                hadSpeechRef.current = true;
                speechStartedAtRef.current ??= performance.now();
                if (silenceSubmitTimerRef.current !== null) {
                  window.clearTimeout(silenceSubmitTimerRef.current);
                  silenceSubmitTimerRef.current = null;
                }
              } else if (!recorderRef.current?.isNeuralVadActive && hadSpeechRef.current) {
                // Fallback RMS VAD silence timeout when Silero WASM is unavailable
                const wordCount = transcriptRef.current.trim().split(/\s+/).filter(Boolean).length;
                if (wordCount >= 3 || modeUsed === "cloud") {
                  scheduleHandsFreeSubmit(2200);
                }
              }
            },
            onSpeechEnd: () => {
              // Silero VAD v5 already waited redemptionMs (~2.0s) of silence after speech
              const wordCount = transcriptRef.current.trim().split(/\s+/).filter(Boolean).length;
              const speechDurationMs = speechStartedAtRef.current
                ? performance.now() - speechStartedAtRef.current
                : 0;
              if (wordCount >= 3 || (modeUsed === "cloud" && speechDurationMs >= 1600)) {
                scheduleHandsFreeSubmit(250);
              }
            },
            onHighNoiseAdapted: () => {
              setNoisyRoom(true);
              setNotice({
                tone: "warn",
                text: "Background noise detected — extra noise filtering is on.",
              });
            },
            onMaxDuration: () => {
              submitCapturedAnswer(isRepeat);
            },
          },
          {
            capturePcm: true,
            enableVad: true,
            denoise: true,
          }
        );
      } catch {
        setMicUnavailable(true);
        if (!browserSpeechStarted) {
          setNotice({
            tone: "warn",
            text: "We couldn't hear you. Check your microphone or type your answer below.",
          });
        }
      }
    },
    [
      comfortLanguage,
      modeUsed,
      soundEnabled,
      stopAllAudio,
      submitCapturedAnswer,
    ]
  );

  useEffect(() => {
    restartListeningRef.current = beginListening;
  }, [beginListening]);

  // Start full voice interview: ASKING -> BUFFER_3S -> LISTENING
  const startVoiceInterview = useCallback(async () => {
    if (activeQuestions.length === 0) return;
    stopAllAudio();
    const reqId = phraseReqIdRef.current;
    setFirstResult(null);
    setRepeatResult(null);
    replaceOriginalUrl(null);
    replaceRepeatUrl(null);
    setNotice(null);
    phaseRef.current = "ASKING";
    setPhase("ASKING");

    const questionAudio = await fetchPhraseAudio(currentQuestion.question);
    if (phraseReqIdRef.current !== reqId || phaseRef.current !== "ASKING") return;

    await speakerRef.current?.speak(currentQuestion.question, questionAudio);
    if (phraseReqIdRef.current === reqId && phaseRef.current === "ASKING") {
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

  useEffect(() => {
    if (!monitoringPlayback) return;

    const monitor = new WavRecorder();
    let voiceSince: number | null = null;
    const playbackId = phraseReqIdRef.current;
    void monitor.start(
      {
        onFrame: ({ dbfs: levelDb, elapsedSeconds: sec, neuralVadActive: nv }) => {
          if (phraseReqIdRef.current !== playbackId) return;
          // Only use dBFS fallback if Silero VAD v5 did not initialize
          if (nv) return;
          if (levelDb < BARGE_IN_MIN_DBFS) {
            voiceSince = null;
            return;
          }
          voiceSince ??= sec;
          if (sec - voiceSince >= BARGE_IN_VOICE_SECONDS) {
            monitor.stopImmediate();
            handleBargeIn();
          }
        },
        onVoiceActivity: (speaking) => {
          if (phraseReqIdRef.current !== playbackId || !speaking) return;
          monitor.stopImmediate();
          handleBargeIn();
        },
      },
      {
        capturePcm: false,
        enableVad: true,
        denoise: true,
        bargeInMode: true,
      }
    ).catch(() => {
      monitor.stopImmediate();
      // Manual interruption (Space / Barge in button) remains available if mic access is denied.
    });

    return () => monitor.stopImmediate();
  }, [handleBargeIn, monitoringPlayback]);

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
      setSubmittingRepeat(false);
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
  // FULL HARDWARE KEYBOARD SHORTCUT SYSTEM (Space, Esc, E, S, R, T, N, ?)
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
          submitCapturedAnswer(cur === "REPEAT_LISTEN");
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

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    beginListening,
    firstResult,
    handleBargeIn,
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

  // 30-second clip progress rail on Transport Bar (GPU scaleX, updated live in onFrame)
  useEffect(() => {
    const bar = transportProgressRef.current;
    if (!bar) return;
    const active = phase === "LISTENING" || phase === "REPEAT_LISTEN";
    if (!active) {
      gsap.to(bar, {
        scaleX: 0,
        autoAlpha: 0,
        duration: 0.18,
        ease: "none",
        overwrite: "auto",
      });
    } else {
      gsap.set(bar, { scaleX: 0, autoAlpha: 1 });
    }
  }, [phase]);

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
  const showInspector =
    phase === "IDLE" ||
    phase === "REPEAT_LISTEN" ||
    (phase === "COACHING" && Boolean(firstResult)) ||
    phase === "SCORECARD";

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

      <main className={showInspector ? "field-body" : "field-body field-body--solo"}>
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
                      ? `TAKE ${submittingRepeat ? "02" : "01"} / PROCESSING · QUESTION ${qNumStr} OF ${qTotalStr}`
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
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              void submitCapturedAnswer(phase === "REPEAT_LISTEN");
                            }
                          }}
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
        {showInspector && (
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

                <button
                  type="button"
                  disabled={activeQuestions.length === 0}
                  className="btn-inst btn-inst--primary w-full !min-h-[46px] !text-[15px]"
                  onClick={startVoiceInterview}
                >
                  Start session
                </button>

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

            {/* Repeat listening: concept coverage guide */}
            {phase === "REPEAT_LISTEN" && (
              <div>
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
            )}

            {/* Coaching Inspector: Compact Coach Signal + Concept Coverage */}
            {phase === "COACHING" && firstResult && (
              <>
                <VoiceSignal
                  phase={activeAudio.role !== "idle" ? "COACHING" : "IDLE"}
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
        )}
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

            {(phase === "LISTENING" || phase === "REPEAT_LISTEN") && (
              <button
                type="button"
                className="btn-inst btn-inst--record"
                onClick={() => submitCapturedAnswer(phase === "REPEAT_LISTEN")}
              >
                Finish answer <kbd className="keycap !hidden sm:!inline-flex !bg-black/20 !text-[#111110] !border-black/25">Space</kbd>
              </button>
            )}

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
