import { useEffect, useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { SessionPhase } from "../types";

interface AcousticDialProps {
  phase: SessionPhase;
  rms: number;
  noisy: boolean;
}

export function AcousticDial({ phase, rms, noisy }: AcousticDialProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const coreRef = useRef<HTMLDivElement>(null);
  const echoRef = useRef<HTMLDivElement>(null);
  const quickScaleRef = useRef<gsap.QuickToFunc | null>(null);

  const isLive =
    phase === "ASKING" ||
    phase === "LISTENING" ||
    phase === "REPEAT_LISTEN" ||
    phase === "COACHING" ||
    phase === "THINKING";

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
          if (coreRef.current) {
            quickScaleRef.current = gsap.quickTo(coreRef.current, "scale", {
              duration: reduced ? 0 : 0.16,
              ease: "power3.out",
            });
          }

          if (echoRef.current && isLive && !reduced) {
            gsap.fromTo(
              echoRef.current,
              { scale: 0.84, autoAlpha: 0.55 },
              {
                scale: 1.58,
                autoAlpha: 0,
                duration: phase === "THINKING" ? 1.1 : 1.7,
                repeat: -1,
                ease: "power2.out",
              }
            );
          } else if (echoRef.current) {
            gsap.set(echoRef.current, { scale: 1, autoAlpha: 0 });
          }

          if (coreRef.current && phase === "THINKING" && !reduced) {
            gsap.to(coreRef.current, {
              scale: 1.18,
              duration: 0.55,
              repeat: -1,
              yoyo: true,
              ease: "sine.inOut",
            });
          }
        },
        wrapRef
      );
      return () => {
        quickScaleRef.current = null;
        mm.revert();
      };
    },
    { scope: wrapRef, dependencies: [phase, isLive], revertOnUpdate: true }
  );

  useEffect(() => {
    if (!quickScaleRef.current || phase === "THINKING") return;
    if (phase === "LISTENING" || phase === "REPEAT_LISTEN") {
      const target = 0.88 + Math.min(0.62, rms * 4.2);
      quickScaleRef.current(target);
    } else if (phase === "ASKING" || phase === "COACHING") {
      quickScaleRef.current(1.08);
    } else {
      quickScaleRef.current(0.95);
    }
  }, [rms, phase]);

  return (
    <div
      ref={wrapRef}
      className="relative grid h-[84px] w-[84px] flex-none place-items-center rounded-full border"
      style={{
        borderColor: noisy ? "var(--warn-ink)" : "var(--accent-line)",
        background:
          "radial-gradient(circle, rgba(160,134,114,0.16) 0%, rgba(17,17,17,0) 72%)",
      }}
      aria-hidden="true"
    >
      <div
        ref={echoRef}
        className="pointer-events-none absolute inset-0 rounded-full border"
        style={{
          borderColor: noisy ? "var(--warn-ink)" : "var(--accent)",
          willChange: "transform, opacity",
        }}
      />
      <div
        ref={coreRef}
        className="h-[34px] w-[34px] rounded-full"
        style={{
          background: noisy ? "var(--warn-ink)" : "var(--accent)",
          willChange: "transform",
        }}
      />
    </div>
  );
}
