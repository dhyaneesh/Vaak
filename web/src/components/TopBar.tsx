import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { ModeUsed, SessionPhase } from "../types";

interface TopBarProps {
  phase: SessionPhase;
  modeUsed: ModeUsed;
  hasByok: boolean;
  onOpenByok: () => void;
  onReset: () => void;
}

const PHASE_LABEL: Record<SessionPhase, string> = {
  IDLE: "Setup",
  ASKING: "Prompting",
  BUFFER_3S: "3s Buffer",
  LISTENING: "Listening",
  THINKING: "Evaluating",
  COACHING: "Reframe",
  REPEAT_LISTEN: "English Repeat",
  SCORECARD: "Scorecard",
};

export function TopBar({
  phase,
  modeUsed,
  hasByok,
  onOpenByok,
  onReset,
}: TopBarProps) {
  const isCloud = modeUsed === "cloud";
  const badgeRef = useRef<HTMLSpanElement>(null);
  const mountedRef = useRef(false);

  useGSAP(
    () => {
      if (!mountedRef.current) {
        mountedRef.current = true;
        return;
      }
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced || !badgeRef.current) return;
      gsap
        .timeline()
        .to(badgeRef.current, { scale: 1.07, duration: 0.14, ease: "power2.out" })
        .to(badgeRef.current, {
          scale: 1,
          duration: 0.24,
          ease: "back.out(2)",
          clearProps: "transform",
        });
    },
    { dependencies: [modeUsed, hasByok] }
  );

  return (
    <header
      className="flex h-[62px] items-center justify-between gap-3 border-b px-5 md:px-7"
      style={{ borderColor: "var(--line)", background: "var(--bg)" }}
    >
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={onReset}
          className="flex items-center gap-2.5 bg-transparent border-0 p-0 cursor-pointer text-left"
          aria-label="Vaak home"
        >
          <span
            className="grid h-6 w-6 place-items-center rounded-[6px] font-mono-meta text-[13px] font-medium"
            style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
          >
            V
          </span>
          <span className="font-display text-[20px] font-medium text-[#f2f2f2]">
            Vaak
          </span>
        </button>

        <span
          className="hidden sm:inline-flex items-center gap-2 font-mono-meta text-[13px]"
          style={{ color: "var(--muted)" }}
        >
          <span>/</span>
          <span>{PHASE_LABEL[phase]}</span>
        </span>
      </div>

      <div className="flex items-center gap-2.5">
        <span
          ref={badgeRef}
          className="inline-flex h-9 items-center gap-2 rounded-[6px] border px-3 font-mono-meta text-[13px]"
          style={{
            borderColor: isCloud ? "var(--ok-line)" : "var(--line)",
            background: isCloud ? "var(--ok-bg)" : "var(--surface)",
            color: isCloud ? "var(--ok-ink)" : "var(--ink)",
          }}
          data-testid="mode-badge"
        >
          <span
            className="h-2 w-2 rounded-full"
            style={{ background: isCloud ? "#9bd6b1" : "var(--accent)" }}
          />
          <span>{isCloud ? "Cloud: Sarvam" : "Local Zero-Key"}</span>
        </span>

        <button
          type="button"
          onClick={onOpenByok}
          className="vaak-btn vaak-btn--secondary !min-h-[36px] !px-3 !text-[13px]"
          aria-label="Configure optional Sarvam API key"
        >
          {hasByok ? "Key set" : "API key"}
        </button>
      </div>
    </header>
  );
}
