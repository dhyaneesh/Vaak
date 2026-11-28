import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { TopBar } from "./components/TopBar";
import { AcousticDial } from "./components/AcousticDial";
import { WaveformMeter, type WaveformHandle } from "./components/WaveformMeter";
import { BufferRing } from "./components/BufferRing";
import { CodeSwitchedText } from "./components/CodeSwitchedText";
import { AudioReplayCard } from "./components/AudioReplayCard";
import { ByokModal } from "./components/ByokModal";
import { QuestionSourcePanel } from "./components/QuestionSourcePanel";
import { AnimatedLanguageWord } from "./components/AnimatedLanguageWord";
import { KeytermChecklist } from "./components/KeytermChecklist";
import {
  ApiError,
  fetchCompanies,
  fetchHealth,
  fetchTracks,
  generateQuestions,
  submitAnswer,
} from "./lib/api";
import { SAMPLE_CLIPS } from "./lib/samples";
import {
  getSpeechRecognitionCtor,
  TranscriptListener,
  VoiceSpeaker,
} from "./lib/speech";
import { WavRecorder } from "./lib/wavRecorder";
import type {
  BannerNotice,
  ComfortLanguage,
  CompanyPack,
  CustomQuestion,
  MicMode,
  ModeUsed,
  SampleClip,
  SessionPhase,
  TrackId,
  TrackQuestion,
  TracksMap,
  TurnResult,
} from "./types";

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

export default function App() {
  const shellRef = useRef<HTMLDivElement>(null);
  const waveformRef = useRef<WaveformHandle>(null);
  const dockProgressRef = useRef<HTMLDivElement>(null);
  const holdBtnRef = useRef<HTMLButtonElement>(null);
  const recorderRef = useRef<WavRecorder | null>(null);
  const listenerRef = useRef<TranscriptListener | null>(null);
  const speakerRef = useRef<VoiceSpeaker | null>(null);

  const freezeTimerRef = useRef<number | null>(null);
  const silenceSubmitTimerRef = useRef<number | null>(null);
  const transcriptRef = useRef("");
  const confidenceRef = useRef<number | null>(null);
  const hadSpeechRef = useRef(false);
  const phaseRef = useRef<SessionPhase>("IDLE");

  // App state
  const [tracks, setTracks] = useState<TracksMap>(FALLBACK_TRACKS);
  const [companies, setCompanies] = useState<CompanyPack[]>([]);
  const [track, setTrack] = useState<TrackId>("dsa");
  const [questionIndex, setQuestionIndex] = useState(0);
  const [comfortLanguage, setComfortLanguage] = useState<ComfortLanguage>("Hindi");
  const [micMode, setMicMode] = useState<MicMode>("vad");
  const [sarvamKey, setSarvamKey] = useState("");
  const [byokOpen, setByokOpen] = useState(false);
  const [modeUsed, setModeUsed] = useState<ModeUsed>("local");

  // Company / JD custom question state (kept strictly in browser memory)
  const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
  const [customQuestions, setCustomQuestions] = useState<CustomQuestion[]>([]);
  const [customSourceLabel, setCustomSourceLabel] = useState("");
  const [matchedSkills, setMatchedSkills] = useState<string[]>([]);
  const [generatingJd, setGeneratingJd] = useState(false);

  // 8-state voice session machine
  const [phase, setPhase] = useState<SessionPhase>("IDLE");
  const [notice, setNotice] = useState<BannerNotice | null>(null);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [manualText, setManualText] = useState("");
  const [rms, setRms] = useState(0);
  const [bins, setBins] = useState<number[]>(() => Array(24).fill(0.12));
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [noisyRoom, setNoisyRoom] = useState(false);
  const [isHolding, setIsHolding] = useState(false);
  const [micUnavailable, setMicUnavailable] = useState(false);

  // Turn results & browser-memory Blob replay URLs
  const [firstResult, setFirstResult] = useState<TurnResult | null>(null);
  const [repeatResult, setRepeatResult] = useState<TurnResult | null>(null);
  const [originalAudioUrl, setOriginalAudioUrl] = useState<string | null>(null);
  const [repeatAudioUrl, setRepeatAudioUrl] = useState<string | null>(null);

  phaseRef.current = phase;

  const activeQuestions: (TrackQuestion | CustomQuestion)[] = useMemo(() => {
    if (track === "custom") {
      if (customQuestions.length > 0) return customQuestions;
      if (companies[0]?.questions.length) return companies[0].questions;
      return FALLBACK_TRACKS.dsa;
    }
    return tracks[track] ?? FALLBACK_TRACKS[track];
  }, [companies, customQuestions, track, tracks]);

  const currentQuestion =
    activeQuestions[questionIndex % activeQuestions.length] ?? FALLBACK_TRACKS.dsa[0];

  const activeCustomQuestion: CustomQuestion | null =
    track === "custom" && "rubric" in currentQuestion ? currentQuestion : null;

  const activeTrackLabel =
    track === "custom" ? customSourceLabel || "Company / JD" : track.toUpperCase();

  const hasSpeechApi = useMemo(
    () => typeof window !== "undefined" && Boolean(getSpeechRecognitionCtor()),
    []
  );

  // Lazy-init audio controllers once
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
  }, []);

  const stopAllAudio = useCallback(() => {
    clearTimers();
    speakerRef.current?.stop();
    listenerRef.current?.stop();
    recorderRef.current?.stopImmediate();
    setIsHolding(false);
  }, [clearTimers]);

  // Initial backend health + tracks + company packs fetch (relative /api/* only)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [health, loadedTracks, loadedCompanies] = await Promise.all([
          fetchHealth(sarvamKey),
          fetchTracks(),
          fetchCompanies(),
        ]);
        if (cancelled) return;
        setModeUsed(health.mode_used);
        setTracks(loadedTracks);
        setCompanies(loadedCompanies);
        if (loadedCompanies.length > 0) {
          setSelectedCompanyId((prev) => prev ?? loadedCompanies[0].id);
          setCustomQuestions((prev) =>
            prev.length > 0 ? prev : loadedCompanies[0].questions
          );
          setCustomSourceLabel((prev) =>
            prev || `${loadedCompanies[0].name} · Usually Asked`
          );
          setMatchedSkills((prev) => (prev.length > 0 ? prev : loadedCompanies[0].tags));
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
  }, [sarvamKey]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopAllAudio();
    };
  }, [stopAllAudio]);

  // Revoke previous Blob URLs safely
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

  // Select one of the 4 curated "usually asked" company packs
  const handleSelectCompanyPreset = useCallback((pack: CompanyPack) => {
    setTrack("custom");
    setSelectedCompanyId(pack.id);
    setCustomQuestions(pack.questions);
    setCustomSourceLabel(`${pack.name} · Usually Asked`);
    setMatchedSkills(pack.tags);
    setQuestionIndex(0);
    setNotice(null);
  }, []);

  // Generate tailored questions from a pasted JD / Company / Role
  const handleGenerateFromJd = useCallback(
    async (input: { company: string; role: string; jobDescription: string }) => {
      setGeneratingJd(true);
      setNotice(null);
      try {
        const res = await generateQuestions(
          {
            company: input.company,
            role: input.role,
            job_description: input.jobDescription,
            count: 5,
          },
          sarvamKey
        );
        setTrack("custom");
        setSelectedCompanyId(null);
        setCustomQuestions(res.questions);
        setCustomSourceLabel(res.source_label);
        setMatchedSkills(res.matched_skills);
        setQuestionIndex(0);
        setModeUsed(res.mode_used);
        setNotice({
          tone: "ok",
          text:
            res.mode_used === "cloud"
              ? `Tailored ${res.questions.length} viva questions with Sarvam Cloud for ${res.source_label}.`
              : `Matched ${res.questions.length} viva questions locally for ${res.source_label}.`,
        });
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `Question generator error (${err.status}): ${err.message}`
            : "Could not generate questions from /api/questions/generate.";
        setNotice({ tone: "error", text: msg });
      } finally {
        setGeneratingJd(false);
      }
    },
    [sarvamKey]
  );

  // Live matched keyterms during LISTENING
  const matchedKeyterms = useMemo(() => {
    const source = (
      phase === "COACHING" || phase === "SCORECARD"
        ? firstResult?.transcript ?? liveTranscript
        : liveTranscript || manualText
    ).toLowerCase();
    return currentQuestion.keyterms.map((term) => ({
      term,
      hit: source.includes(term.toLowerCase()),
    }));
  }, [currentQuestion.keyterms, firstResult, liveTranscript, manualText, phase]);

  // Submit current captured recording / transcript to /api/turn or /api/repeat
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
          text: "No speech detected yet. Speak into your mic or type your answer below.",
        });
        return;
      }

      if (recorded?.url) {
        if (isRepeat) replaceRepeatUrl(recorded.url);
        else replaceOriginalUrl(recorded.url);
      }

      setPhase("THINKING");
      setNotice(null);

      try {
        const result = await submitAnswer({
          endpoint: isRepeat ? "/api/repeat" : "/api/turn",
          track,
          questionId: currentQuestion.id,
          comfortLanguage,
          sarvamKey,
          transcript: finalTranscript,
          confidence: confidenceRef.current,
          durationSeconds:
            recorded?.durationSeconds ?? Math.max(3, finalTranscript.split(/\s+/).length / 2),
          wavBlob: recorded?.blob ?? null,
          preferWavUpload: useCloudWav,
          customQuestion: activeCustomQuestion,
        });

        setModeUsed(result.mode_used);
        if (sarvamKey.trim() && result.mode_used === "local") {
          setNotice({
            tone: "warn",
            text: "Sarvam Cloud degraded to Local Zero-Key fallback for this turn.",
          });
        }

        // Low-Confidence Retry (action === "clarify") — no score penalty
        if (result.action === "clarify") {
          setNotice({
            tone: "warn",
            text: `Low-confidence audio — no score penalty. ${result.spoken_reply}`,
          });
          setPhase(isRepeat ? "REPEAT_LISTEN" : "LISTENING");
          speakerRef.current?.speak(result.spoken_reply, result.audio_base64);
          return;
        }

        if (isRepeat) {
          setRepeatResult(result);
          setPhase("SCORECARD");
          speakerRef.current?.speak(result.spoken_reply, result.audio_base64);
        } else {
          setFirstResult(result);
          setPhase("COACHING");
          speakerRef.current?.speak(result.spoken_reply, result.audio_base64);
        }
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `Evaluation error (${err.status}): ${err.message}`
            : "Network error while contacting /api.";
        setNotice({ tone: "error", text: msg });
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
      replaceOriginalUrl,
      replaceRepeatUrl,
      sarvamKey,
      track,
    ]
  );

  // Open microphone + Web Speech + Hostel Noise & 5s Freeze Nudge monitors
  const beginListening = useCallback(
    async (isRepeat: boolean, activeMicMode: MicMode = micMode) => {
      stopAllAudio();
      transcriptRef.current = "";
      confidenceRef.current = null;
      hadSpeechRef.current = false;
      setLiveTranscript("");
      setManualText("");
      setElapsedSeconds(0);
      setNoisyRoom(false);
      setMicUnavailable(false);
      setPhase(isRepeat ? "REPEAT_LISTEN" : "LISTENING");

      // 5s Freeze Nudge — encourage student verbally without closing the mic
      freezeTimerRef.current = window.setTimeout(() => {
        if (
          (phaseRef.current === "LISTENING" || phaseRef.current === "REPEAT_LISTEN") &&
          !hadSpeechRef.current &&
          !transcriptRef.current.trim()
        ) {
          const nudgeMsg = isRepeat
            ? "Take your time. Try reading the two-sentence English reframe at a steady pace."
            : `Take your time. You can answer in ${comfortLanguage} or mix ${comfortLanguage} and English.`;
          setNotice({ tone: "ok", text: `5s freeze nudge: ${nudgeMsg}` });
          speakerRef.current?.speak(nudgeMsg);
        }
      }, 5000);

      const speechStarted = listenerRef.current?.start(
        (text, conf) => {
          transcriptRef.current = text;
          confidenceRef.current = conf;
          setLiveTranscript(text);
          if (text.trim().length > 0) {
            hadSpeechRef.current = true;
          }
        },
        (errCode) => {
          if (errCode === "not-allowed") {
            setMicUnavailable(true);
          }
        }
      );

      try {
        await recorderRef.current?.start(
          {
            onFrame: ({ rms: level, bins: spectrum, elapsedSeconds: sec }) => {
              setRms(level);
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
            onHostelNoise: (reason, level) => {
              setNoisyRoom(true);
              setMicMode("hold");
              recorderRef.current?.setMonitorNoise(false);
              recorderRef.current?.setCapturePcm(false);
              const detail =
                reason === "sustained-floor"
                  ? `Hostel noise floor stayed high (${level.toFixed(2)} RMS for 3s).`
                  : "Repeated room noise spikes triggered 2 false starts.";
              const verbalAlert =
                "Background noise is high. Switched to Hold-to-Speak so room noise will not cut you off.";
              setNotice({
                tone: "warn",
                text: `${detail} Switched automatically to Hold-to-Speak.`,
              });
              speakerRef.current?.speak(verbalAlert);
            },
            onMaxDuration: () => {
              setNotice({
                tone: "ok",
                text: "Reached the 30-second clip limit. Submitting your answer now.",
              });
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
            text: "Microphone access unavailable. Type your answer below or use a bundled sample clip.",
          });
        }
      }
    },
    [comfortLanguage, micMode, stopAllAudio, submitCapturedAnswer]
  );

  // Start full voice interview: ASKING -> BUFFER_3S -> LISTENING
  const startVoiceInterview = useCallback(async () => {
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
  }, [currentQuestion.question, replaceOriginalUrl, replaceRepeatUrl, stopAllAudio]);

  // Barge-In during ASKING or COACHING
  const handleBargeIn = useCallback(() => {
    const isCoaching = phaseRef.current === "COACHING";
    speakerRef.current?.stop();
    waveformRef.current?.playBargeInCut();
    beginListening(isCoaching);
  }, [beginListening]);

  // Run one of the 3 bundled Hinglish/Tanglish WAV clips (1-click mic-free flow)
  const runBundledSample = useCallback(
    async (clip: SampleClip) => {
      stopAllAudio();
      setTrack(clip.track);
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
          sarvamKey,
          sampleId: clip.id,
        });
        setModeUsed(result.mode_used);
        setFirstResult(result);
        setPhase("COACHING");
        speakerRef.current?.speak(result.spoken_reply, result.audio_base64);
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? `Sample turn failed (${err.status}): ${err.message}`
            : "Failed to run sample clip against /api/turn.";
        setNotice({ tone: "error", text: msg });
        setPhase("IDLE");
      }
    },
    [replaceOriginalUrl, replaceRepeatUrl, sarvamKey, stopAllAudio, tracks]
  );

  // Hold-to-Speak pointer handlers
  const handleHoldStart = () => {
    if (phase !== "LISTENING" && phase !== "REPEAT_LISTEN") return;
    speakerRef.current?.stop();
    setIsHolding(true);
    hadSpeechRef.current = true;
    recorderRef.current?.setCapturePcm(true);
  };

  const handleHoldEnd = () => {
    if (!isHolding) return;
    setIsHolding(false);
    submitCapturedAnswer(phase === "REPEAT_LISTEN");
  };

  // Spacebar shortcut for Barge-In during ASKING / COACHING
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || byokOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return;
      if (phaseRef.current === "ASKING" || phaseRef.current === "COACHING") {
        e.preventDefault();
        handleBargeIn();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [byokOpen, handleBargeIn]);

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

  // GSAP Choreography
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(
        {
          reduce: "(prefers-reduced-motion: reduce)",
          normal: "(prefers-reduced-motion: no-preference)",
        },
        (ctx) => {
          const reduced = Boolean(ctx.conditions?.reduce);
          const dur = (d: number) => (reduced ? 0 : d);

          const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
          const heads = shellRef.current?.querySelectorAll('[data-anim="head"]');
          const cards = shellRef.current?.querySelectorAll('[data-anim="card"]');
          const reframe = shellRef.current?.querySelectorAll('[data-anim="reframe"]');

          if (heads && heads.length) {
            tl.from(
              heads,
              {
                autoAlpha: 0,
                y: reduced ? 0 : 14,
                duration: dur(0.38),
                stagger: dur(0.05),
                clearProps: "transform",
              },
              0
            );
          }
          if (cards && cards.length) {
            tl.from(
              cards,
              {
                autoAlpha: 0,
                y: reduced ? 0 : 16,
                duration: dur(0.42),
                stagger: dur(0.055),
                clearProps: "transform",
              },
              reduced ? 0 : 0.06
            );
          }
          if (reframe && reframe.length) {
            tl.from(
              reframe,
              {
                autoAlpha: 0,
                y: reduced ? 0 : 18,
                scale: reduced ? 1 : 0.985,
                duration: dur(0.46),
                ease: "power2.out",
                clearProps: "transform",
              },
              reduced ? 0 : 0.14
            );
          }

          if (phase === "SCORECARD") {
            shellRef.current
              ?.querySelectorAll<HTMLElement>("[data-count-to]")
              .forEach((el, idx) => {
                const fromVal =
                  el.dataset.countFrom !== undefined ? Number(el.dataset.countFrom) : 0;
                const toVal = Number(el.dataset.countTo);
                const decimals = Number(el.dataset.decimals || 0);
                if (Number.isNaN(toVal)) return;
                if (reduced) {
                  el.textContent = toVal.toFixed(decimals);
                  return;
                }
                const proxy = { v: fromVal };
                tl.to(
                  proxy,
                  {
                    v: toVal,
                    duration: 0.85,
                    ease: "power2.out",
                    onUpdate: () => {
                      el.textContent = proxy.v.toFixed(decimals);
                    },
                  },
                  0.12 + idx * 0.07
                );
              });
          }
        },
        shellRef
      );
      return () => mm.revert();
    },
    { scope: shellRef, dependencies: [phase], revertOnUpdate: true }
  );

  // 1. Question Queue & JD Generation Cascade + Active Question Glide (IDLE)
  const queueSignature = `${track}|${selectedCompanyId ?? ""}|${customSourceLabel}|${activeQuestions.map((q) => q.id).join(",")}`;
  useGSAP(
    () => {
      if (phase !== "IDLE") return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) return;
      const rows = shellRef.current?.querySelectorAll("[data-q-row]");
      const pills = shellRef.current?.querySelectorAll("[data-skill-pill]");
      const tl = gsap.timeline({ defaults: { ease: "power2.out" } });
      if (pills && pills.length) {
        tl.from(
          pills,
          { autoAlpha: 0, y: 6, duration: 0.24, stagger: 0.03, clearProps: "transform" },
          0
        );
      }
      if (rows && rows.length) {
        tl.from(
          rows,
          { autoAlpha: 0, y: 8, duration: 0.26, stagger: 0.035, clearProps: "transform" },
          0.04
        );
      }
    },
    { scope: shellRef, dependencies: [queueSignature, phase], revertOnUpdate: true }
  );

  useGSAP(
    () => {
      if (phase !== "IDLE") return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const el = shellRef.current?.querySelector("[data-active-question]");
      if (reduced || !el) return;
      gsap.fromTo(
        el,
        { autoAlpha: 0.35, y: 7 },
        { autoAlpha: 1, y: 0, duration: 0.24, ease: "power2.out", clearProps: "transform" }
      );
    },
    { scope: shellRef, dependencies: [currentQuestion.id, phase] }
  );

  // 4. 30-Second Clip Progress Rail on Bottom Dock (GPU scaleX) + Hold-to-Speak Pressure Pulse
  useEffect(() => {
    const bar = dockProgressRef.current;
    if (!bar) return;
    const active = phase === "LISTENING" || phase === "REPEAT_LISTEN";
    const ratio = active ? Math.max(0, Math.min(1, elapsedSeconds / 30)) : 0;
    gsap.to(bar, {
      scaleX: ratio,
      autoAlpha: active ? 1 : 0,
      duration: active ? 0.14 : 0.2,
      ease: "none",
      overwrite: "auto",
    });
  }, [elapsedSeconds, phase]);

  useGSAP(
    () => {
      const btn = holdBtnRef.current;
      if (!btn) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (isHolding && !reduced) {
        gsap.fromTo(
          btn,
          { scale: 0.985, boxShadow: "0 0 0 0px rgba(160, 134, 114, 0.36)" },
          {
            scale: 0.975,
            boxShadow: "0 0 0 8px rgba(160, 134, 114, 0)",
            duration: 0.85,
            repeat: -1,
            ease: "power2.out",
          }
        );
      } else {
        gsap.set(btn, { clearProps: "transform,boxShadow" });
      }
    },
    { dependencies: [isHolding], revertOnUpdate: true }
  );

  // 5. Failure-Handler & Status Banner Slide-In (Hostel Noise / 5s Nudge / Clarify / JD Success)
  useGSAP(
    () => {
      if (!notice) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const banners = shellRef.current?.querySelectorAll("[data-notice-banner]");
      if (reduced || !banners || !banners.length) return;
      gsap.fromTo(
        banners,
        { autoAlpha: 0, y: -8 },
        { autoAlpha: 1, y: 0, duration: 0.28, ease: "power2.out", clearProps: "transform" }
      );
    },
    { scope: shellRef, dependencies: [notice?.text, notice?.tone] }
  );

  const scoreSource = repeatResult ?? firstResult;
  const accuracyVal = scoreSource?.accuracy ?? firstResult?.accuracy ?? 0;
  const wpmVal = scoreSource?.wpm ?? firstResult?.wpm ?? 0;
  const fillersSummary = summarizeFillers(
    scoreSource?.filler_counts ?? firstResult?.filler_counts ?? {}
  );
  const origSwitchPct = firstResult?.code_switch_percent ?? 0;
  const repSwitchPct = repeatResult?.code_switch_percent ?? 0;

  return (
    <div ref={shellRef} className="desk-shell">
      <TopBar
        phase={phase}
        modeUsed={modeUsed}
        hasByok={Boolean(sarvamKey.trim())}
        onOpenByok={() => setByokOpen(true)}
        onReset={resetToSetup}
      />

      <main className="desk-body">
        {/* ======================================================= LEFT STAGE (62%) */}
        <section className="desk-stage" aria-live="polite">
          {phase === "IDLE" && (
            <>
              <div>
                <span
                  data-anim="head"
                  className="font-mono-meta text-[13px]"
                  style={{ color: "var(--accent)" }}
                >
                  VAAK · VOICE VIVA STUDIO
                </span>
                <h1
                  data-anim="head"
                  className="font-display mt-3.5 mb-3.5 text-[clamp(32px,3.8vw,52px)] leading-[1.08] font-normal"
                >
                  Speak technical answers in{" "}
                  <AnimatedLanguageWord
                    language={comfortLanguage}
                    onCycle={() => {
                      const order: ComfortLanguage[] = ["Hindi", "Tamil", "Telugu"];
                      setComfortLanguage(
                        order[(order.indexOf(comfortLanguage) + 1) % order.length]
                      );
                    }}
                  />{" "}
                  + English. Reframe aloud in interview English.
                </h1>
                <p
                  data-anim="head"
                  className="m-0 max-w-[54ch] text-[17px] leading-[1.55]"
                  style={{ color: "var(--muted)" }}
                >
                  Practice DSA, DBMS, company usually-asked rounds, or paste any job description
                  for tailored viva questions. Audio stays in your browser.
                </p>
                {notice && (
                  <div
                    data-notice-banner
                    className={`notice-box mt-5 ${
                      notice.tone === "error"
                        ? "notice-box--error"
                        : notice.tone === "ok"
                        ? "notice-box--ok"
                        : ""
                    }`}
                  >
                    {notice.text}
                  </div>
                )}
              </div>

              <div
                data-anim="card"
                className="flex flex-col gap-4 rounded-[18px] border p-6"
                style={{ borderColor: "var(--line)", background: "var(--surface)" }}
              >
                <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
                  <AcousticDial phase={phase} rms={0} noisy={false} />
                  <div className="flex-1" data-active-question>
                    <div
                      className="font-mono-meta mb-1.5 text-[13px]"
                      style={{ color: "var(--accent)" }}
                    >
                      READY · {activeTrackLabel} · Q{questionIndex + 1} OF {activeQuestions.length}
                    </div>
                    <div className="text-[20px] leading-[1.35]">{currentQuestion.question}</div>
                    {activeCustomQuestion?.matched_reason && (
                      <div
                        className="font-mono-meta mt-2 text-[12px]"
                        style={{ color: "var(--muted)" }}
                      >
                        {activeCustomQuestion.matched_reason}
                      </div>
                    )}
                  </div>
                </div>

                {track === "custom" && matchedSkills.length > 0 && (
                  <div
                    className="flex flex-wrap items-center gap-1.5 border-t pt-3.5"
                    style={{ borderColor: "var(--line)" }}
                  >
                    <span
                      className="font-mono-meta mr-1 text-[12px]"
                      style={{ color: "var(--muted)" }}
                    >
                      Skills:
                    </span>
                    {matchedSkills.map((skill) => (
                      <span
                        key={skill}
                        data-skill-pill
                        className="font-mono-meta rounded-[5px] border px-2 py-0.5 text-[12px]"
                        style={{
                          borderColor: "var(--line)",
                          background: "var(--bg)",
                          color: "var(--ink)",
                        }}
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                )}

                {activeQuestions.length > 1 && (
                  <div
                    className="stat-list border-t pt-2"
                    style={{ borderColor: "var(--line)" }}
                  >
                    {activeQuestions.map((q, idx) => {
                      const selected = idx === questionIndex % activeQuestions.length;
                      return (
                        <button
                          key={q.id}
                          type="button"
                          data-q-row
                          onClick={() => setQuestionIndex(idx)}
                          aria-pressed={selected}
                          className="flex w-full cursor-pointer items-baseline gap-3 border-0 bg-transparent px-2.5 py-2.5 text-left text-[14px] transition-colors"
                          style={{
                            background: selected ? "rgba(160, 134, 114, 0.12)" : "transparent",
                            color: selected ? "var(--ink)" : "var(--muted)",
                            borderRadius: "6px",
                          }}
                        >
                          <span
                            className="font-mono-meta flex-none text-[12px]"
                            style={{ color: selected ? "var(--accent)" : "var(--muted)" }}
                          >
                            0{idx + 1}
                          </span>
                          <span className="leading-[1.4]">{q.question}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {(phase === "ASKING" ||
            phase === "BUFFER_3S" ||
            phase === "LISTENING" ||
            phase === "REPEAT_LISTEN" ||
            phase === "THINKING") && (
            <>
              <div>
                <div
                  data-anim="head"
                  className="mb-4 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="font-mono-meta text-[13px]" style={{ color: "var(--accent)" }}>
                    {phase === "REPEAT_LISTEN"
                      ? `REPEAT IN ENGLISH · ${activeTrackLabel} Q${questionIndex + 1}`
                      : `${activeTrackLabel} · QUESTION ${questionIndex + 1} OF ${activeQuestions.length}`}
                  </span>
                  <span className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                    {formatSeconds(elapsedSeconds)}
                  </span>
                </div>

                <h2
                  data-anim="head"
                  className="font-display m-0 mb-5 text-[clamp(26px,2.8vw,38px)] leading-[1.14] font-normal"
                >
                  {phase === "REPEAT_LISTEN" && firstResult?.reframe
                    ? firstResult.reframe
                    : currentQuestion.question}
                </h2>

                {phase === "BUFFER_3S" && (
                  <BufferRing
                    language={comfortLanguage}
                    onComplete={() => beginListening(false)}
                  />
                )}

                {phase === "ASKING" && (
                  <div className="notice-box notice-box--ok" data-anim="card">
                    Vaak is speaking the prompt. Click <strong>Barge in now</strong> or press{" "}
                    <kbd className="font-mono-meta">Space</kbd> anytime to interrupt and answer.
                  </div>
                )}

                {notice && (
                  <div
                    data-notice-banner
                    className={`notice-box mt-3 ${
                      notice.tone === "error"
                        ? "notice-box--error"
                        : notice.tone === "ok"
                        ? "notice-box--ok"
                        : ""
                    }`}
                  >
                    {notice.text}
                  </div>
                )}
              </div>

              <div
                data-anim="card"
                className="flex flex-col gap-5 rounded-[18px] border p-6 sm:flex-row sm:items-center"
                style={{ borderColor: "var(--line)", background: "var(--surface)" }}
              >
                <AcousticDial phase={phase} rms={rms} noisy={noisyRoom} />
                <div className="flex-1">
                  <div
                    className="font-mono-meta mb-2 text-[13px]"
                    style={{ color: "var(--muted)" }}
                  >
                    {phase === "THINKING"
                      ? "EVALUATING TRANSCRIPT & PREPARING REFRAME…"
                      : phase === "REPEAT_LISTEN"
                      ? "LIVE ENGLISH REPEAT TRANSCRIPT"
                      : `LIVE TRANSCRIPT · ${comfortLanguage.toUpperCase()} + ENGLISH`}
                  </div>
                  <p className="m-0 text-[19px] leading-[1.55]">
                    {liveTranscript ? (
                      liveTranscript
                    ) : (
                      <span style={{ color: "var(--muted)" }}>
                        {phase === "ASKING"
                          ? "Listening for barge-in…"
                          : phase === "BUFFER_3S"
                          ? "Mic opens automatically after the 3-second ring."
                          : phase === "THINKING"
                          ? "Scoring rubric concepts and generating coaching…"
                          : micMode === "hold"
                          ? "Hold the bronze button below while speaking."
                          : "Start speaking naturally — Vaak listens hands-free."}
                      </span>
                    )}
                  </p>

                  {(phase === "LISTENING" || phase === "REPEAT_LISTEN") &&
                    (micUnavailable || !hasSpeechApi || phase === "REPEAT_LISTEN") && (
                      <div className="mt-4">
                        <label
                          htmlFor="manual-transcript"
                          className="font-mono-meta mb-1.5 block text-[12px]"
                          style={{ color: "var(--muted)" }}
                        >
                          {micUnavailable || !hasSpeechApi
                            ? "Browser mic / SpeechRecognition fallback — type or edit transcript"
                            : "Optional mic-free text input"}
                        </label>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <input
                            id="manual-transcript"
                            type="text"
                            value={manualText}
                            onChange={(e) => setManualText(e.target.value)}
                            placeholder={
                              phase === "REPEAT_LISTEN"
                                ? "Type or paste the English reframe…"
                                : `Type a ${comfortLanguage} + English answer…`
                            }
                            className="h-11 flex-1 rounded-[6px] border px-3 text-[15px]"
                            style={{
                              borderColor: "var(--line-strong)",
                              background: "var(--bg)",
                              color: "var(--ink)",
                            }}
                          />
                          {phase === "REPEAT_LISTEN" && firstResult?.reframe && (
                            <button
                              type="button"
                              className="vaak-btn vaak-btn--secondary !min-h-[44px] !px-3.5 !text-[13px]"
                              onClick={() => submitCapturedAnswer(true, firstResult.reframe ?? "")}
                            >
                              Submit reframe text
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                </div>
              </div>
            </>
          )}

          {phase === "COACHING" && firstResult && (
            <>
              <div>
                <span
                  data-anim="head"
                  className="font-mono-meta text-[13px]"
                  style={{ color: "var(--accent)" }}
                >
                  COACHING · ACCURACY {(firstResult.accuracy ?? 0).toFixed(1)} / 10 ·{" "}
                  {firstResult.code_switch_percent ?? 0}% CODE-SWITCHED
                </span>
                <h2
                  data-anim="head"
                  className="font-display mt-2.5 mb-5 text-[clamp(26px,2.8vw,38px)] leading-[1.14] font-normal"
                >
                  Repeat this two-sentence interview-English version aloud.
                </h2>

                {notice && (
                  <div className="notice-box mb-4" data-notice-banner>
                    {notice.text}
                  </div>
                )}

                <div
                  data-anim="reframe"
                  className="rounded-[18px] border p-6"
                  style={{ borderColor: "var(--accent-line)", background: "var(--surface)" }}
                >
                  <div
                    className="font-mono-meta mb-2.5 text-[13px]"
                    style={{ color: "var(--accent)" }}
                  >
                    INTERVIEW-ENGLISH REFRAME
                  </div>
                  <p className="m-0 text-[22px] leading-[1.5]">
                    {firstResult.reframe ?? firstResult.spoken_reply}
                  </p>
                </div>
              </div>

              <div
                data-anim="card"
                className="rounded-[12px] border p-5"
                style={{ borderColor: "var(--line)", background: "var(--bg)" }}
              >
                <div
                  className="font-mono-meta mb-2 text-[13px]"
                  style={{ color: "var(--muted)" }}
                >
                  YOUR MIXED ANSWER (CODE-SWITCHED TOKENS UNDERLINED)
                </div>
                <CodeSwitchedText
                  text={firstResult.transcript}
                  tokens={firstResult.code_switched_tokens}
                  muted
                />
              </div>
            </>
          )}

          {phase === "SCORECARD" && (
            <>
              <div>
                <span
                  data-anim="head"
                  className="font-mono-meta text-[13px]"
                  style={{ color: "var(--accent)" }}
                >
                  SCORECARD · {activeTrackLabel} · {currentQuestion.id}
                </span>
                <h2
                  data-anim="head"
                  className="font-display mt-2.5 mb-5 text-[clamp(26px,2.8vw,38px)] leading-[1.14] font-normal"
                >
                  Original mixed answer vs. repeated English answer
                </h2>

                <div className="grid grid-cols-1 items-stretch gap-4 md:grid-cols-2">
                  <div data-anim="card" className="h-full">
                    <AudioReplayCard
                      label="ORIGINAL MIXED ANSWER"
                      transcript={firstResult?.transcript ?? ""}
                      audioUrl={originalAudioUrl}
                    />
                  </div>
                  <div data-anim="card" className="h-full">
                    <AudioReplayCard
                      label="REPEATED ENGLISH ANSWER"
                      transcript={repeatResult?.transcript ?? ""}
                      audioUrl={repeatAudioUrl}
                      accent
                    />
                  </div>
                </div>
              </div>

              {(repeatResult?.follow_up ?? firstResult?.follow_up) && (
                <div data-anim="card" className="rail-card">
                  <div
                    className="font-mono-meta text-[13px]"
                    style={{ color: "var(--muted)" }}
                  >
                    LIKELY INTERVIEWER FOLLOW-UP
                  </div>
                  <div className="mt-1.5 text-[18px] leading-[1.4]">
                    {repeatResult?.follow_up ?? firstResult?.follow_up}
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        {/* ======================================================= RIGHT INSPECTOR RAIL (38%) */}
        <aside className="desk-rail" aria-label="Session controls and live telemetry">
          {phase === "IDLE" && (
            <>
              <QuestionSourcePanel
                track={track}
                tracks={tracks}
                companies={companies}
                selectedCompanyId={selectedCompanyId}
                generating={generatingJd}
                onSelectTrack={(nextTrack) => {
                  setTrack(nextTrack);
                  setQuestionIndex(0);
                  setNotice(null);
                }}
                onSelectCompanyPreset={handleSelectCompanyPreset}
                onGenerateFromJd={handleGenerateFromJd}
              />

              <div data-anim="card">
                <div
                  className="font-mono-meta mb-2.5 text-[13px]"
                  style={{ color: "var(--muted)" }}
                >
                  02 · COMFORT LANGUAGE
                </div>
                <div className="flex flex-wrap gap-2">
                  {(["Hindi", "Tamil", "Telugu"] as ComfortLanguage[]).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      className="seg-choice"
                      aria-pressed={comfortLanguage === lang}
                      onClick={() => setComfortLanguage(lang)}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              </div>

              <div data-anim="card">
                <div
                  className="font-mono-meta mb-2.5 text-[13px]"
                  style={{ color: "var(--muted)" }}
                >
                  03 · MICROPHONE MODE
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="seg-choice"
                    aria-pressed={micMode === "vad"}
                    onClick={() => setMicMode("vad")}
                  >
                    Hands-Free VAD
                  </button>
                  <button
                    type="button"
                    className="seg-choice"
                    aria-pressed={micMode === "hold"}
                    onClick={() => setMicMode("hold")}
                  >
                    Hold-to-Speak
                  </button>
                </div>
              </div>

              <div data-anim="card" className="rail-card mt-auto">
                <div
                  className="font-mono-meta mb-2.5 text-[13px]"
                  style={{ color: "var(--muted)" }}
                >
                  NO MIC? TEST A BUNDLED WAV CLIP
                </div>
                <div className="flex flex-col gap-2">
                  {SAMPLE_CLIPS.map((clip) => (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => runBundledSample(clip)}
                      className="vaak-btn vaak-btn--secondary !justify-between !px-3.5 !text-[14px]"
                    >
                      <span>{clip.title}</span>
                      <span
                        className="font-mono-meta text-[12px]"
                        style={{ color: "var(--muted)" }}
                      >
                        {clip.comfortLanguage === "Tamil" ? "TA" : "HI"} · {clip.durationSeconds}s
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {(phase === "ASKING" ||
            phase === "BUFFER_3S" ||
            phase === "LISTENING" ||
            phase === "REPEAT_LISTEN" ||
            phase === "THINKING") && (
            <>
              <div data-anim="card" className="rail-card">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                    ACOUSTIC FLOOR
                  </span>
                  <span
                    className="font-mono-meta text-[13px]"
                    style={{ color: noisyRoom ? "var(--warn-ink)" : "var(--muted)" }}
                  >
                    {rms.toFixed(2)} RMS {noisyRoom ? "· noisy" : ""}
                  </span>
                </div>
                <WaveformMeter ref={waveformRef} bins={bins} phase={phase} noisy={noisyRoom} />
                <div
                  className="font-mono-meta mt-2 text-[12px]"
                  style={{ color: "var(--muted)" }}
                >
                  {micMode === "vad"
                    ? "Auto-switches to Hold-to-Speak after 3s room noise"
                    : "Hold-to-Speak active · release button to submit"}
                </div>
              </div>

              {phase === "REPEAT_LISTEN" ? (
                <div data-anim="card" className="rail-card flex-1">
                  <div
                    className="font-mono-meta mb-2 text-[13px]"
                    style={{ color: "var(--muted)" }}
                  >
                    KEYTERMS TO INCLUDE ({currentQuestion.keyterms.length})
                  </div>
                  <KeytermChecklist
                    items={matchedKeyterms}
                    questionId={`${currentQuestion.id}-repeat`}
                    unhitLabel="pending"
                  />
                </div>
              ) : (
                <div data-anim="card" className="rail-card flex-1">
                  <div
                    className="font-mono-meta mb-2 text-[13px]"
                    style={{ color: "var(--muted)" }}
                  >
                    BLIND VIVA RUBRIC
                  </div>
                  <p
                    className="mt-0 mb-3 text-[14px] leading-[1.5]"
                    style={{ color: "var(--muted)" }}
                  >
                    {currentQuestion.keyterms.length} technical concepts are evaluated silently and
                    revealed only after you submit your answer.
                  </p>
                  <div className="stat-list text-[14px]">
                    <div className="flex justify-between py-2.5">
                      <span style={{ color: "var(--muted)" }}>Language mix</span>
                      <span>{comfortLanguage} + English</span>
                    </div>
                    <div className="flex justify-between py-2.5">
                      <span style={{ color: "var(--muted)" }}>Interrupt prompt</span>
                      <span className="font-mono-meta text-[13px]">Space / Barge-in</span>
                    </div>
                    <div className="flex justify-between py-2.5">
                      <span style={{ color: "var(--muted)" }}>Silence nudge</span>
                      <span className="font-mono-meta text-[13px]">After 5s pause</span>
                    </div>
                    <div className="flex justify-between py-2.5">
                      <span style={{ color: "var(--muted)" }}>Clip cap</span>
                      <span className="font-mono-meta text-[13px]">30 seconds max</span>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {phase === "COACHING" && firstResult && (
            <>
              <div data-anim="card" className="rail-card">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                    COACH SPOKEN REPLY
                  </span>
                  <button
                    type="button"
                    className="vaak-btn vaak-btn--secondary !min-h-[34px] !px-2.5 !text-[12px]"
                    onClick={() =>
                      speakerRef.current?.speak(firstResult.spoken_reply, firstResult.audio_base64)
                    }
                  >
                    Replay voice
                  </button>
                </div>
                <WaveformMeter ref={waveformRef} bins={bins} phase={phase} noisy={false} />
                <p
                  className="mt-2.5 mb-0 text-[14px] leading-[1.5]"
                  style={{ color: "var(--muted)" }}
                >
                  “{firstResult.spoken_reply}”
                </p>
              </div>

              <div data-anim="card" className="rail-card">
                <div
                  className="font-mono-meta mb-2 text-[13px]"
                  style={{ color: "var(--muted)" }}
                >
                  FIRST-TURN SNAPSHOT
                </div>
                <div className="stat-list text-[14px]">
                  <div className="flex justify-between py-2.5">
                    <span>Technical accuracy</span>
                    <span className="font-mono-meta">
                      {(firstResult.accuracy ?? 0).toFixed(1)} / 10
                    </span>
                  </div>
                  <div className="flex justify-between py-2.5">
                    <span>Code-switched share</span>
                    <span className="font-mono-meta">{firstResult.code_switch_percent ?? 0}%</span>
                  </div>
                  <div className="flex justify-between py-2.5">
                    <span>Pace</span>
                    <span className="font-mono-meta">
                      {firstResult.wpm ? `${firstResult.wpm} WPM` : "—"}
                    </span>
                  </div>
                  <div className="flex justify-between py-2.5">
                    <span>Fillers</span>
                    <span className="font-mono-meta">
                      {summarizeFillers(firstResult.filler_counts).total}
                    </span>
                  </div>
                </div>
              </div>

              <div data-anim="card" className="rail-card">
                <div
                  className="font-mono-meta mb-2 text-[13px]"
                  style={{ color: "var(--muted)" }}
                >
                  KEYTERMS REVEALED ({matchedKeyterms.filter((k) => k.hit).length} /{" "}
                  {matchedKeyterms.length})
                </div>
                <KeytermChecklist
                  items={matchedKeyterms}
                  questionId={`${currentQuestion.id}-coach`}
                  unhitLabel="missed"
                />
              </div>
            </>
          )}

          {phase === "SCORECARD" && (
            <>
              <div data-anim="card" className="rail-card">
                <div className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                  TECHNICAL ACCURACY
                </div>
                <div className="font-display mt-1.5 text-[44px] leading-[1.08]">
                  <span data-count-to={accuracyVal.toFixed(1)} data-decimals="1">
                    {accuracyVal.toFixed(1)}
                  </span>{" "}
                  <span className="text-[20px]" style={{ color: "var(--muted)" }}>
                    / 10
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div data-anim="card" className="rail-card">
                  <div className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                    FLUENCY
                  </div>
                  <div className="font-display mt-1 text-[28px]">
                    <span data-count-to={wpmVal} data-decimals="0">
                      {wpmVal}
                    </span>{" "}
                    <span className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                      WPM
                    </span>
                  </div>
                </div>
                <div data-anim="card" className="rail-card">
                  <div className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                    FILLERS
                  </div>
                  <div className="font-display mt-1 text-[28px]">
                    <span data-count-to={fillersSummary.total} data-decimals="0">
                      {fillersSummary.total}
                    </span>
                  </div>
                  {fillersSummary.detail && (
                    <div
                      className="font-mono-meta mt-1 text-[12px]"
                      style={{ color: "var(--muted)" }}
                    >
                      {fillersSummary.detail}
                    </div>
                  )}
                </div>
              </div>

              <div data-anim="card" className="rail-card">
                <div className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
                  CODE-SWITCH REDUCTION
                </div>
                <div className="font-display mt-1 text-[32px]">
                  {origSwitchPct.toFixed(0)}%{" "}
                  <span style={{ color: "var(--accent)" }}>→</span>{" "}
                  <span
                    data-count-from={origSwitchPct.toFixed(0)}
                    data-count-to={repSwitchPct.toFixed(0)}
                    data-decimals="0"
                  >
                    {repSwitchPct.toFixed(0)}
                  </span>
                  %
                </div>
              </div>
            </>
          )}
        </aside>
      </main>

      {/* ======================================================= FIXED BOTTOM TRANSPORT DOCK */}
      <footer className="desk-dock">
        <div ref={dockProgressRef} className="dock-progress" aria-hidden="true" />
        <div className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
          {phase} · {activeTrackLabel} · {comfortLanguage} ·{" "}
          {micMode === "vad" ? "Hands-Free VAD" : "Hold-to-Speak"}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {phase === "IDLE" && (
            <button
              type="button"
              className="vaak-btn vaak-btn--primary vaak-btn--lg"
              onClick={startVoiceInterview}
            >
              Start voice session
            </button>
          )}

          {phase === "ASKING" && (
            <button
              type="button"
              className="vaak-btn vaak-btn--primary vaak-btn--lg"
              onClick={handleBargeIn}
            >
              Barge in and answer
            </button>
          )}

          {phase === "BUFFER_3S" && (
            <button
              type="button"
              className="vaak-btn vaak-btn--primary vaak-btn--lg"
              onClick={() => beginListening(false)}
            >
              Skip buffer and speak
            </button>
          )}

          {(phase === "LISTENING" || phase === "REPEAT_LISTEN") &&
            (micMode === "hold" && !micUnavailable ? (
              <button
                ref={holdBtnRef}
                type="button"
                className="vaak-btn vaak-btn--primary vaak-btn--lg"
                onPointerDown={handleHoldStart}
                onPointerUp={handleHoldEnd}
                onPointerLeave={handleHoldEnd}
              >
                {isHolding ? "Release to submit" : "Hold to speak"}
              </button>
            ) : (
              <button
                type="button"
                className="vaak-btn vaak-btn--primary vaak-btn--lg"
                onClick={() => submitCapturedAnswer(phase === "REPEAT_LISTEN")}
              >
                {phase === "REPEAT_LISTEN"
                  ? "Submit English repeat"
                  : "Submit answer for coaching"}
              </button>
            ))}

          {phase === "THINKING" && (
            <button type="button" className="vaak-btn vaak-btn--primary vaak-btn--lg" disabled>
              Evaluating answer…
            </button>
          )}

          {phase === "COACHING" && (
            <button
              type="button"
              className="vaak-btn vaak-btn--primary vaak-btn--lg"
              onClick={handleBargeIn}
            >
              Record English repeat
            </button>
          )}

          {phase === "SCORECARD" && (
            <button
              type="button"
              className="vaak-btn vaak-btn--primary vaak-btn--lg"
              onClick={nextQuestion}
            >
              Start next question
            </button>
          )}
        </div>

        <div className="flex items-center justify-start gap-2 md:justify-end">
          {phase === "IDLE" ? (
            <button
              type="button"
              className="vaak-btn vaak-btn--secondary !min-h-[38px] !px-3.5 !text-[13px]"
              onClick={nextQuestion}
            >
              Switch question
            </button>
          ) : phase === "COACHING" ? (
            <button
              type="button"
              className="vaak-btn vaak-btn--secondary !min-h-[38px] !px-3.5 !text-[13px]"
              onClick={() => beginListening(false)}
            >
              Re-record mixed
            </button>
          ) : (
            <button
              type="button"
              className="vaak-btn vaak-btn--secondary !min-h-[38px] !px-3.5 !text-[13px]"
              onClick={resetToSetup}
            >
              Back to setup
            </button>
          )}
        </div>
      </footer>

      <ByokModal
        open={byokOpen}
        currentKey={sarvamKey}
        onSave={(key) => {
          setSarvamKey(key);
          setByokOpen(false);
        }}
        onClose={() => setByokOpen(false)}
      />
    </div>
  );
}
