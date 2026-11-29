import { useMemo } from "react";
import {
  extractPronunciationHints,
  splitBreathClauses,
  splitReframeSentences,
} from "../lib/pronunciation";
import type { ActiveAudioState, PlaybackRate } from "../types";

interface ReframeCoachBlockProps {
  spokenReply: string;
  reframe: string;
  playbackRate: PlaybackRate;
  activeAudio: ActiveAudioState;
  onToggleSpeed: () => void;
  onPlayCoachTip: () => void;
  onPlayReframe: () => void;
  onPlaySentence: (sentence: string, index: number) => void;
  onPlayWord: (word: string) => void;
  onStopAudio: () => void;
}

export function ReframeCoachBlock({
  spokenReply,
  reframe,
  playbackRate,
  activeAudio,
  onToggleSpeed,
  onPlayCoachTip,
  onPlayReframe,
  onPlaySentence,
  onPlayWord,
  onStopAudio,
}: ReframeCoachBlockProps) {
  const sentences = useMemo(() => splitReframeSentences(reframe), [reframe]);
  const hints = useMemo(() => extractPronunciationHints(reframe), [reframe]);

  const coachSpeaking = activeAudio.role === "coach";
  const reframeSpeaking = activeAudio.role === "reframe";

  return (
    <div className="flex flex-col gap-5">
      {/* Visual COACH TIP card — synchronized with Coach Tip audio before handing off to Exact Answer */}
      <div
        data-reveal
        data-testid="coach-tip-card"
        className="rounded-[6px] border px-4 py-3.5 transition-colors"
        style={{
          borderColor: coachSpeaking ? "var(--accent)" : "var(--border-strong)",
          background: coachSpeaking ? "var(--surface)" : "var(--panel)",
        }}
      >
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <span
            className="inline-flex items-center gap-2 tech-label"
            style={{ color: coachSpeaking ? "var(--accent)" : "var(--text-muted)" }}
          >
            {coachSpeaking && (
              <span
                aria-hidden="true"
                className="h-2 w-2 animate-pulse rounded-full"
                style={{ background: "var(--accent)" }}
              />
            )}
            <span>COACH TIP</span>
          </span>

          <button
            type="button"
            className="btn-inst btn-inst--ghost !min-h-[28px] !px-2.5 !text-[12px]"
            onClick={coachSpeaking ? onStopAudio : onPlayCoachTip}
          >
            {coachSpeaking ? "Stop" : "Coach tip"}{" "}
            <kbd className="keycap !hidden sm:!inline-flex ml-1">R</kbd>
          </button>
        </div>

        <p className="m-0 text-[15px] leading-[1.55]" style={{ color: "var(--text-primary)" }}>
          {spokenReply}
        </p>
      </div>

      {/* 02 / TRY EXPLAINING IT THIS WAY — Exact Spoken Answer + 0.75x Slow + Sentence Shadowing */}
      <div
        data-reveal
        data-testid="exact-answer-block"
        className="border-t pt-6"
        style={{ borderColor: "var(--border)" }}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
          <span
            className="inline-flex items-center gap-2 tech-label"
            style={{ color: "var(--accent)" }}
          >
            {reframeSpeaking && (
              <span
                aria-hidden="true"
                className="h-2 w-2 animate-pulse rounded-full"
                style={{ background: "var(--accent)" }}
              />
            )}
            <span>02 / TRY EXPLAINING IT THIS WAY</span>
          </span>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onToggleSpeed}
              aria-pressed={playbackRate === 0.75}
              title="Toggle slow pronunciation speed (S)"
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
              data-testid="speed-toggle-btn"
            >
              {playbackRate === 0.75 ? "0.75× Slow" : "1.0× Normal"}
              <kbd className="keycap !hidden sm:!inline-flex ml-1">S</kbd>
            </button>

            <button
              type="button"
              onClick={reframeSpeaking ? onStopAudio : onPlayReframe}
              className="btn-inst btn-inst--secondary !min-h-[32px] !px-3 !text-[13px]"
              style={{
                borderColor: "var(--accent)",
                background: reframeSpeaking ? "var(--accent-surface)" : "transparent",
                color: "var(--text-primary)",
              }}
              data-testid="hear-answer-btn"
            >
              {reframeSpeaking ? "Stop" : "Hear answer"}
              <kbd className="keycap !hidden sm:!inline-flex ml-1">E</kbd>
            </button>
          </div>
        </div>

        {/* Clickable sentence-by-sentence shadowing rows with visual breath-pause markers */}
        <div className="rule-list">
          {sentences.map((sentence, idx) => {
            const isThisSentence =
              reframeSpeaking ||
              (activeAudio.role === "sentence" && activeAudio.index === idx);
            const clauses = splitBreathClauses(sentence);

            return (
              <button
                key={`${idx}-${sentence.slice(0, 16)}`}
                type="button"
                onClick={() => onPlaySentence(sentence, idx)}
                className="group flex w-full cursor-pointer items-baseline gap-3.5 border-0 px-3 py-3 text-left transition-colors"
                style={{
                  background: isThisSentence ? "var(--surface)" : "transparent",
                  borderLeft: isThisSentence
                    ? "2px solid var(--accent)"
                    : "2px solid transparent",
                }}
                aria-label={`Hear sentence ${idx + 1}: ${sentence}`}
              >
                <span
                  className="font-mono-meta flex-none text-[11px]"
                  style={{ color: isThisSentence ? "var(--accent)" : "var(--text-muted)" }}
                >
                  {String(idx + 1).padStart(2, "0")}
                </span>

                <span className="font-display flex-1 text-[clamp(19px,2vw,24px)] font-normal leading-[1.42] tracking-[-0.015em] text-[#eeece7]">
                  {clauses.map((clause, cIdx) => (
                    <span key={cIdx}>
                      {clause}
                      {cIdx < clauses.length - 1 && (
                        <>
                          ,{" "}
                          <span
                            aria-hidden="true"
                            className="mx-0.5 inline-block font-mono-meta text-[14px] align-middle"
                            style={{ color: "var(--accent)" }}
                            title="Short breath pause"
                          >
                            ·
                          </span>{" "}
                        </>
                      )}
                    </span>
                  ))}
                </span>

                <span
                  className="font-mono-meta flex-none text-[11px] opacity-75 transition-opacity group-hover:opacity-100"
                  style={{ color: isThisSentence ? "var(--accent)" : "var(--text-muted)" }}
                >
                  {activeAudio.role === "sentence" && activeAudio.index === idx
                    ? "Playing"
                    : "Listen"}
                </span>
              </button>
            );
          })}
        </div>

        {/* Conditional SAY IT CLEARLY pronunciation strip (only when tricky CS words appear) */}
        {hints.length > 0 && (
          <div
            data-testid="pronunciation-strip"
            className="mt-4 rounded-[6px] border px-3.5 py-3"
            style={{ borderColor: "var(--border)", background: "var(--panel)" }}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="tech-label">SAY IT CLEARLY</span>
              <span className="font-mono-meta text-[11px]" style={{ color: "var(--text-muted)" }}>
                Tap a word to hear it slowly
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {hints.map((hint) => {
                const isWordActive =
                  activeAudio.role === "word" && activeAudio.word === hint.word;
                return (
                  <button
                    key={hint.word}
                    type="button"
                    onClick={() => onPlayWord(hint.word)}
                    className="btn-inst btn-inst--secondary !min-h-[32px] !gap-2 !px-2.5 !text-[12.5px]"
                    style={{
                      borderColor: isWordActive ? "var(--accent)" : "var(--border-strong)",
                      background: isWordActive ? "var(--surface-raised)" : "var(--canvas)",
                    }}
                  >
                    <span style={{ color: "var(--text-primary)" }}>{hint.word}</span>
                    <span
                      className="font-mono-meta text-[11px]"
                      style={{ color: "var(--accent)" }}
                    >
                      {hint.phonetic}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
