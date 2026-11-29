import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { ComfortLanguage } from "../types";

interface AnimatedLanguageWordProps {
  language: ComfortLanguage;
  onCycle?: () => void;
}

export function AnimatedLanguageWord({ language, onCycle }: AnimatedLanguageWordProps) {
  const wrapRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);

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
          if (reduced) {
            if (textRef.current) gsap.set(textRef.current, { autoAlpha: 1, y: 0 });
            if (barRef.current) gsap.set(barRef.current, { scaleX: 1 });
            return;
          }

          const tl = gsap.timeline();
          if (textRef.current) {
            tl.fromTo(
              textRef.current,
              { y: 14, autoAlpha: 0 },
              {
                y: 0,
                autoAlpha: 1,
                duration: 0.36,
                ease: "power3.out",
                clearProps: "transform",
              },
              0
            );
          }
          if (barRef.current) {
            tl.fromTo(
              barRef.current,
              { scaleX: 0 },
              { scaleX: 1, duration: 0.4, ease: "power2.out" },
              0.06
            );
          }
        },
        wrapRef
      );
      return () => mm.revert();
    },
    { scope: wrapRef, dependencies: [language], revertOnUpdate: true }
  );

  return (
    <button
      ref={wrapRef}
      type="button"
      onClick={onCycle}
      title="Click to cycle comfort language"
      className="relative inline-block cursor-pointer border-0 bg-transparent p-0 pb-[3px] align-baseline font-inherit text-inherit transition-colors hover:text-[var(--accent-hover)]"
      style={{ font: "inherit", letterSpacing: "inherit", lineHeight: "inherit" }}
    >
      <span
        ref={textRef}
        className="inline-block"
        style={{ willChange: "transform, opacity" }}
      >
        {language}
      </span>
      <span
        ref={barRef}
        aria-hidden="true"
        className="pointer-events-none absolute right-0 bottom-0 left-0 h-[3px] rounded-full"
        style={{
          background: "var(--accent)",
          transformOrigin: "left center",
          willChange: "transform",
        }}
      />
    </button>
  );
}
