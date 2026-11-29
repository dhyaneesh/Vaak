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
  unhitLabel = "Pending",
}: KeytermChecklistProps) {
  const prevHitsRef = useRef<Set<string>>(new Set());
  const badgeRefs = useRef<Record<string, HTMLSpanElement | null>>({});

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
          if (badge) {
            gsap.fromTo(
              badge,
              { scale: 0.82, autoAlpha: 0.4 },
              {
                scale: 1,
                autoAlpha: 1,
                duration: 0.24,
                ease: "power2.out",
                clearProps: "transform",
              }
            );
          }
        }
      } else if (!item.hit && wasHit) {
        prevHitsRef.current.delete(item.term);
      }
    }
  }, [items]);

  return (
    <div className="rule-list">
      {items.map(({ term, hit }) => (
        <div
          key={term}
          className="flex items-center justify-between gap-2 py-2.5 text-[14px]"
        >
          <span style={{ color: hit ? "var(--text-primary)" : "var(--text-secondary)" }}>
            {term}
          </span>
          <span
            ref={(el) => {
              badgeRefs.current[term] = el;
            }}
            className="font-mono-meta inline-block text-[11px]"
            style={{ color: hit ? "var(--success)" : "var(--text-muted)" }}
          >
            {hit ? "Covered" : unhitLabel}
          </span>
        </div>
      ))}
    </div>
  );
}
