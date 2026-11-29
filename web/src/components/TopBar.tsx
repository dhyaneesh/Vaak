import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { ModeUsed, SessionPhase } from "../types";
import { phaseToLed, StatusLED } from "./StatusLED";

interface TopBarProps {
  phase: SessionPhase;
  modeUsed: ModeUsed;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onOpenShortcuts: () => void;
  onReset: () => void;
}

const SECTION_LABEL: Record<SessionPhase, string> = {
  IDLE: "setup",
  ASKING: "practice",
  BUFFER_3S: "practice",
  LISTENING: "practice",
  THINKING: "practice",
  COACHING: "review",
  REPEAT_LISTEN: "repeat",
  SCORECARD: "compare",
};

export function TopBar({
  phase,
  modeUsed,
  soundEnabled,
  onToggleSound,
  onOpenShortcuts,
  onReset,
}: TopBarProps) {
  const isCloud = modeUsed === "cloud";
  const badgeRef = useRef<HTMLSpanElement>(null);
  const mountedRef = useRef(false);
  const led = phaseToLed(phase);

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
        .to(badgeRef.current, { scale: 1.05, duration: 0.12, ease: "power2.out" })
        .to(badgeRef.current, {
          scale: 1,
          duration: 0.18,
          ease: "power2.out",
          clearProps: "transform",
        });
    },
    { dependencies: [modeUsed] }
  );

  return (
    <header className="field-header">
      <div className="flex items-center gap-3.5">
        <button
          type="button"
          onClick={onReset}
          className="flex cursor-pointer items-baseline border-0 bg-transparent p-0 text-left"
          aria-label="vaak home"
        >
          <span className="font-display text-[20px] font-medium tracking-[-0.04em] text-[#eeece7]">
            vaak
          </span>
          <span className="font-display text-[20px] font-medium" style={{ color: "var(--accent)" }}>
            .
          </span>
        </button>

        <span
          className="hidden sm:inline-flex items-center gap-2 font-mono-meta text-[12px]"
          style={{ color: "var(--text-muted)" }}
        >
          <span>/</span>
          <span>{SECTION_LABEL[phase]}</span>
        </span>

        {phase !== "IDLE" && (
          <span
            className="hidden md:inline-flex border-l pl-3.5"
            style={{ borderColor: "var(--border)" }}
          >
            <StatusLED kind={led.kind} label={led.label} />
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <span
          ref={badgeRef}
          className="inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-[4px] border px-2.5 font-mono-meta text-[11px] tracking-[0.04em]"
          style={{
            borderColor: isCloud ? "rgba(145, 190, 162, 0.4)" : "var(--border)",
            background: isCloud ? "rgba(145, 190, 162, 0.08)" : "var(--panel)",
            color: isCloud ? "var(--success)" : "var(--text-secondary)",
          }}
          data-testid="mode-badge"
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: isCloud ? "var(--success)" : "var(--accent)" }}
          />
          <span>{isCloud ? "Cloud: Sarvam" : "Local Zero-Key"}</span>
        </span>

        <button
          type="button"
          onClick={onToggleSound}
          aria-pressed={soundEnabled}
          aria-label={soundEnabled ? "Mute instrument audio cues" : "Enable instrument audio cues"}
          title={soundEnabled ? "Audio cues on" : "Audio cues muted"}
          className="btn-inst btn-inst--ghost !hidden sm:!inline-flex !min-h-[32px] !px-2 font-mono-meta !text-[11px]"
        >
          {soundEnabled ? "SFX ON" : "SFX OFF"}
        </button>

        <button
          type="button"
          onClick={onOpenShortcuts}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
          className="btn-inst btn-inst--ghost !hidden sm:!inline-flex !min-h-[32px] !px-2 font-mono-meta !text-[12px]"
        >
          ?
        </button>
      </div>
    </header>
  );
}
