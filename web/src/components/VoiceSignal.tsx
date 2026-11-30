import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import gsap from "gsap";
import type { SessionPhase } from "../types";
import { phaseToLed, StatusLED } from "./StatusLED";

export interface VoiceSignalHandle {
  playBargeInCut: () => void;
  updateBins: (bins: number[]) => void;
}

interface VoiceSignalProps {
  phase: SessionPhase;
  noisy?: boolean;
  height?: number;
  compact?: boolean;
}

const BAR_COUNT = 56;

export const VoiceSignal = forwardRef<VoiceSignalHandle, VoiceSignalProps>(
  function VoiceSignal({ phase, noisy = false, height = 116, compact = false }, ref) {
    const barsRef = useRef<(HTMLSpanElement | null)[]>([]);
    const cutLockRef = useRef(false);
    const phaseRef = useRef<SessionPhase>(phase);
    const noisyRef = useRef<boolean>(noisy);
    phaseRef.current = phase;
    noisyRef.current = noisy;

    useImperativeHandle(ref, () => ({
      playBargeInCut() {
        const bars = barsRef.current.filter(Boolean) as HTMLSpanElement[];
        if (!bars.length) return;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (reduced) return;
        cutLockRef.current = true;
        gsap
          .timeline({
            onComplete: () => {
              cutLockRef.current = false;
            },
          })
          .to(bars, {
            scaleY: 0.04,
            duration: 0.08,
            ease: "power4.in",
            stagger: { amount: 0.06, from: "edges" },
            overwrite: "auto",
          })
          .to(bars, {
            scaleY: 0.72,
            duration: 0.14,
            ease: "power2.out",
            stagger: { amount: 0.1, from: "center" },
            overwrite: "auto",
          });
      },
      updateBins(nextBins: number[]) {
        const curPhase = phaseRef.current;
        if ((curPhase !== "LISTENING" && curPhase !== "REPEAT_LISTEN") || cutLockRef.current) {
          return;
        }
        const bars = barsRef.current.filter(Boolean) as HTMLSpanElement[];
        if (!bars.length) return;
        const isNoisy = noisyRef.current;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        for (let i = 0; i < bars.length; i++) {
          const amp = nextBins[i] ?? 0;
          bars[i].classList.toggle("signal-bar--rec", !isNoisy && amp > 0.08);
        }
        gsap.to(bars, {
          scaleY: (i: number) => {
            const v = nextBins[i] ?? 0;
            return Math.max(0.045, Math.min(1, v * 1.15));
          },
          duration: reduced ? 0 : 0.09,
          ease: "power2.out",
          overwrite: "auto",
        });
      },
    }));

    // Non-recording states: flat idle hairline, 1.2s segmented processing scanner, or gentle speaking envelope
    useEffect(() => {
      const bars = barsRef.current.filter(Boolean) as HTMLSpanElement[];
      if (phase === "LISTENING" || phase === "REPEAT_LISTEN") {
        if (noisy) {
          for (const bar of bars) bar.classList.remove("signal-bar--rec");
        }
        return;
      }
      for (const bar of bars) bar.classList.remove("signal-bar--rec");
      if (!bars.length) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      if (reduced || phase === "IDLE" || phase === "BUFFER_3S" || phase === "SCORECARD") {
        gsap.to(bars, { scaleY: 0.045, duration: reduced ? 0 : 0.18, overwrite: "auto" });
        return;
      }

      if (phase === "THINKING") {
        // 1,200ms segmented scanning pulse across the 56 bars
        let step = 0;
        const tick = () => {
          if (cutLockRef.current) return;
          const center = (step % BAR_COUNT);
          step = (step + 3) % BAR_COUNT;
          gsap.to(bars, {
            scaleY: (i: number) => {
              const dist = Math.min(Math.abs(i - center), BAR_COUNT - Math.abs(i - center));
              if (dist < 6) return 0.72 - dist * 0.1;
              return 0.06;
            },
            duration: 0.11,
            ease: "power2.out",
            overwrite: "auto",
          });
        };
        tick();
        const timer = window.setInterval(tick, 65);
        return () => window.clearInterval(timer);
      }

      // ASKING or COACHING playback envelope
      const timer = window.setInterval(() => {
        if (cutLockRef.current) return;
        const t = performance.now() / 160;
        gsap.to(bars, {
          scaleY: (i: number) => {
            const env = Math.sin((i / (BAR_COUNT - 1)) * Math.PI);
            const wave = 0.22 + Math.abs(Math.sin(t + i * 0.31)) * 0.55;
            return Math.max(0.05, wave * env);
          },
          duration: 0.12,
          ease: "power2.out",
          overwrite: "auto",
        });
      }, 110);

      return () => window.clearInterval(timer);
    }, [noisy, phase]);

    const led = phaseToLed(phase);
    const isRec = phase === "LISTENING" || phase === "REPEAT_LISTEN";
    const isSpeaking = phase === "ASKING" || phase === "COACHING";
    const isProc = phase === "THINKING";

    return (
      <div
        className="rounded-[8px] border"
        style={{
          borderColor: isRec && noisy ? "rgba(214, 182, 120, 0.45)" : "var(--border)",
          background: "var(--panel)",
          padding: compact ? "12px 14px" : "16px 20px",
        }}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="tech-label">VAAK / SIGNAL 01</span>
          <StatusLED kind={led.kind} label={led.label} />
        </div>

        <div
          className="flex w-full items-center justify-between"
          style={{ height: `${height}px` }}
          role="img"
          aria-label={`Vaak voice signal — ${led.label.toLowerCase()}`}
        >
          {Array.from({ length: BAR_COUNT }).map((_, i) => {
            const toneClass = noisy
              ? "signal-bar--warn"
              : isSpeaking || isProc
              ? "signal-bar--brass"
              : "";
            return (
              <span
                key={i}
                ref={(el) => {
                  barsRef.current[i] = el;
                }}
                className={`signal-bar ${compact ? "signal-bar--compact" : ""} ${toneClass}`}
              />
            );
          })}
        </div>
      </div>
    );
  }
);
