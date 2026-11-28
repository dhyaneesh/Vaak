import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import gsap from "gsap";
import type { SessionPhase } from "../types";

export interface WaveformHandle {
  playBargeInCut: () => void;
}

interface WaveformMeterProps {
  bins: number[];
  phase: SessionPhase;
  noisy: boolean;
}

const BAR_COUNT = 24;

export const WaveformMeter = forwardRef<WaveformHandle, WaveformMeterProps>(
  function WaveformMeter({ bins, phase, noisy }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const barsRef = useRef<(HTMLSpanElement | null)[]>([]);
    const cutLockRef = useRef(false);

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
            scaleY: 0.06,
            duration: 0.08,
            ease: "power4.in",
            stagger: { amount: 0.07, from: "edges" },
            overwrite: "auto",
          })
          .to(bars, {
            scaleY: 0.9,
            duration: 0.16,
            ease: "back.out(2)",
            stagger: { amount: 0.12, from: "center" },
            overwrite: "auto",
          });
      },
    }));

    // Ambient gentle motion during ASKING / COACHING / THINKING when mic isn't streaming
    useEffect(() => {
      if (phase === "LISTENING" || phase === "REPEAT_LISTEN") return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const bars = barsRef.current.filter(Boolean) as HTMLSpanElement[];
      if (!bars.length) return;

      if (reduced || phase === "IDLE" || phase === "BUFFER_3S" || phase === "SCORECARD") {
        gsap.to(bars, { scaleY: 0.14, duration: 0.2, overwrite: "auto" });
        return;
      }

      const timer = window.setInterval(() => {
        if (cutLockRef.current) return;
        const t = performance.now() / 190;
        gsap.to(bars, {
          scaleY: (i: number) => 0.18 + Math.abs(Math.sin(t + i * 0.44)) * 0.62,
          duration: 0.15,
          ease: "power2.out",
          overwrite: "auto",
        });
      }, 140);

      return () => window.clearInterval(timer);
    }, [phase]);

    // Live FFT bins during LISTENING / REPEAT_LISTEN
    useEffect(() => {
      if ((phase !== "LISTENING" && phase !== "REPEAT_LISTEN") || cutLockRef.current) return;
      const bars = barsRef.current.filter(Boolean) as HTMLSpanElement[];
      if (!bars.length) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      gsap.to(bars, {
        scaleY: (i: number) => Math.max(0.12, Math.min(1, (bins[i] ?? 0) * 1.35 + 0.12)),
        duration: reduced ? 0 : 0.1,
        ease: "power2.out",
        overwrite: "auto",
      });
    }, [bins, phase]);

    const speakingActive =
      phase === "ASKING" ||
      phase === "COACHING" ||
      phase === "LISTENING" ||
      phase === "REPEAT_LISTEN";

    return (
      <div
        ref={containerRef}
        className="flex h-[46px] items-center gap-[3px]"
        role="img"
        aria-label="Live acoustic level meter"
      >
        {Array.from({ length: BAR_COUNT }).map((_, i) => {
          const val = bins[i] ?? 0;
          const isHot = speakingActive && (noisy || val > 0.28 || (phase === "ASKING" && i % 2 === 0));
          return (
            <span
              key={i}
              ref={(el) => {
                barsRef.current[i] = el;
              }}
              className={`wave-bar ${
                noisy ? "wave-bar--warn" : isHot ? "wave-bar--active" : ""
              }`}
            />
          );
        })}
      </div>
    );
  }
);
