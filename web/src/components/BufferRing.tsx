import { useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

interface BufferRingProps {
  onComplete: () => void;
  language: string;
}

const CIRCUMFERENCE = 2 * Math.PI * 23; // ~144.51

export function BufferRing({ onComplete, language }: BufferRingProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const circleRef = useRef<SVGCircleElement>(null);
  const digitRef = useRef<HTMLSpanElement>(null);
  const doneRef = useRef(onComplete);
  doneRef.current = onComplete;
  const [secondsLeft, setSecondsLeft] = useState(3);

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
          const tl = gsap.timeline({
            onComplete: () => doneRef.current(),
          });

          if (circleRef.current) {
            tl.fromTo(
              circleRef.current,
              { strokeDashoffset: 0 },
              { strokeDashoffset: CIRCUMFERENCE, duration: 3, ease: "none" },
              0
            );
          }

          [3, 2, 1].forEach((n, idx) => {
            tl.call(() => setSecondsLeft(n), undefined, idx);
            if (digitRef.current && !reduced) {
              tl.fromTo(
                digitRef.current,
                { scale: 1.35, autoAlpha: 0.4 },
                { scale: 1, autoAlpha: 1, duration: 0.34, ease: "back.out(1.7)" },
                idx
              );
            }
          });
        },
        wrapRef
      );
      return () => mm.revert();
    },
    { scope: wrapRef }
  );

  return (
    <div
      ref={wrapRef}
      className="flex items-center gap-4 rounded-[12px] border px-4 py-3.5"
      style={{
        borderColor: "var(--accent-line)",
        background: "var(--accent-soft)",
      }}
      role="status"
      aria-live="polite"
    >
      <div className="relative h-[54px] w-[54px] flex-none">
        <svg viewBox="0 0 54 54" className="h-[54px] w-[54px] -rotate-90" aria-hidden="true">
          <circle
            cx="27"
            cy="27"
            r="23"
            fill="none"
            stroke="rgba(242,242,242,0.14)"
            strokeWidth="3"
          />
          <circle
            ref={circleRef}
            cx="27"
            cy="27"
            r="23"
            fill="none"
            stroke="var(--accent)"
            strokeWidth="3"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={0}
            strokeLinecap="round"
          />
        </svg>
        <span
          ref={digitRef}
          className="absolute inset-0 grid place-items-center font-mono-meta text-[20px] font-medium"
          style={{ color: "var(--ink)" }}
        >
          {secondsLeft}
        </span>
      </div>
      <div>
        <div className="font-mono-meta text-[13px]" style={{ color: "var(--accent)" }}>
          BUFFER_3S · THINKING PAUSE
        </div>
        <div className="mt-0.5 text-[15px]" style={{ color: "var(--ink)" }}>
          Gather your first sentence — mic opens in {secondsLeft}s ({language} + English ready).
        </div>
      </div>
    </div>
  );
}
