import { useEffect, useRef } from "react";
import gsap from "gsap";

export interface KeytermItem {
  term: string;
  hit: boolean;
}

interface KeytermChecklistProps {
  items: KeytermItem[];
  questionId: string;
  unhitLabel?: string;
}

export function KeytermChecklist({
  items,
  questionId,
  unhitLabel = "pending",
}: KeytermChecklistProps) {
  const prevHitsRef = useRef<Set<string>>(new Set());
  const badgeRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const flashRefs = useRef<Record<string, HTMLSpanElement | null>>({});

  // Reset hit tracking whenever the question changes
  useEffect(() => {
    prevHitsRef.current = new Set();
  }, [questionId]);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const item of items) {
      const wasHit = prevHitsRef.current.has(item.term);
      if (item.hit && !wasHit) {
        prevHitsRef.current.add(item.term);
        if (!reduced) {
          const badge = badgeRefs.current[item.term];
          const flash = flashRefs.current[item.term];
          if (badge) {
            gsap.fromTo(
              badge,
              { scale: 0.68, autoAlpha: 0.35 },
              {
                scale: 1,
                autoAlpha: 1,
                duration: 0.34,
                ease: "back.out(2)",
                clearProps: "transform",
              }
            );
          }
          if (flash) {
            gsap
              .timeline()
              .fromTo(
                flash,
                { scaleX: 0, autoAlpha: 0.35 },
                { scaleX: 1, autoAlpha: 0.22, duration: 0.26, ease: "power2.out" }
              )
              .to(flash, { autoAlpha: 0, duration: 0.35, ease: "power1.out" });
          }
        }
      } else if (!item.hit && wasHit) {
        prevHitsRef.current.delete(item.term);
      }
    }
  }, [items]);

  return (
    <div className="stat-list">
      {items.map(({ term, hit }) => (
        <div
          key={term}
          className="relative flex items-center justify-between overflow-hidden py-2.5 text-[14px]"
        >
          <span
            ref={(el) => {
              flashRefs.current[term] = el;
            }}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 origin-left rounded-[4px]"
            style={{
              background: "var(--ok-ink)",
              opacity: 0,
              transform: "scaleX(0)",
              willChange: "transform, opacity",
            }}
          />
          <span className="relative z-10">{term}</span>
          <span
            ref={(el) => {
              badgeRefs.current[term] = el;
            }}
            className="font-mono-meta relative z-10 inline-block text-[12px]"
            style={{ color: hit ? "var(--ok-ink)" : "var(--muted)" }}
          >
            {hit ? "✓ heard" : unhitLabel}
          </span>
        </div>
      ))}
    </div>
  );
}
