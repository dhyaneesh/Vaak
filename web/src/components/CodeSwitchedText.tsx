import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

interface CodeSwitchedTextProps {
  text: string;
  tokens: string[];
  muted?: boolean;
}

export function CodeSwitchedText({ text, tokens, muted = false }: CodeSwitchedTextProps) {
  const wrapRef = useRef<HTMLParagraphElement>(null);
  const tokenSet = new Set(tokens.map((t) => t.trim().toLowerCase()).filter(Boolean));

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
          const bars = wrapRef.current?.querySelectorAll(".cs-token__bar");
          if (bars && bars.length) {
            gsap.fromTo(
              bars,
              { scaleX: reduced ? 1 : 0 },
              {
                scaleX: 1,
                duration: reduced ? 0 : 0.32,
                stagger: reduced ? 0 : 0.04,
                ease: "power2.out",
                delay: reduced ? 0 : 0.16,
              }
            );
          }
        },
        wrapRef
      );
      return () => mm.revert();
    },
    { scope: wrapRef, dependencies: [text, tokens.join("|")], revertOnUpdate: true }
  );

  // Split preserving whitespace and punctuation while isolating word tokens
  const parts = text.split(/(\s+)/);

  return (
    <p
      ref={wrapRef}
      className="m-0 text-[18px] leading-[1.6]"
      style={{ color: muted ? "var(--text-secondary)" : "var(--text-primary)" }}
    >
      {parts.map((part, idx) => {
        const match = part.match(
          /^([^\p{L}\p{N}\p{M}]*)([\p{L}\p{N}\p{M}’'-]+)([^\p{L}\p{N}\p{M}]*)$/u
        );
        if (match && tokenSet.has(match[2].toLowerCase())) {
          const [, lead, word, trail] = match;
          return (
            <span key={idx}>
              {lead}
              <span className="cs-token">
                {word}
                <span className="cs-token__bar" aria-hidden="true" />
              </span>
              {trail}
            </span>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </p>
  );
}
