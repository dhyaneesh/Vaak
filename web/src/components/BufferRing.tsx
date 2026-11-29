import { useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

interface BufferRingProps {
  onComplete: () => void;
}

const CIRCUMFERENCE = 2 * Math.PI * 20;

export function BufferRing({ onComplete }: BufferRingProps) {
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
                { scale: 1.2, autoAlpha: 0.45 },
                { scale: 1, autoAlpha: 1, duration: 0.24, ease: "power2.out" },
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
      className="flex items-center gap-3.5 rounded-[6px] border px-4 py-2.5"
      style={{
        borderColor: "var(--accent)",
        background: "var(--accent-surface)",
      }}
      role="status"
      aria-live="polite"
    >
      <div className="relative h-[44px] w-[44px] flex-none">
        <svg viewBox="0 0 48 48" className="h-[44px] w-[44px] -rotate-90" aria-hidden="true">
          <circle
            cx="24"
            cy="24"
            r="20"
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="2.5"
          />
          <circle
            ref={circleRef}
            cx="24"
            cy="24"
            r="20"
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={0}
            strokeLinecap="round"
          />
        </svg>
        <span
          ref={digitRef}
          className="absolute inset-0 grid place-items-center font-mono-meta text-[16px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          {secondsLeft}
        </span>
      </div>
      <div className="text-[14px]" style={{ color: "var(--text-primary)" }}>
        Microphone opens in {secondsLeft}s
      </div>
    </div>
  );
}
