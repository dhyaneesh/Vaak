import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

interface ShortcutModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  { key: "Space", desc: "Start, barge in, or finish recording" },
  { key: "Hold Space", desc: "Hold-to-speak when manual mode is active" },
  { key: "Esc", desc: "Stop playback or cancel active recording" },
  { key: "E", desc: "Hear exact English answer" },
  { key: "S", desc: "Toggle 0.75× slow / 1.0× speed" },
  { key: "R", desc: "Replay coach tip" },
  { key: "T", desc: "Retry current question" },
  { key: "N", desc: "Next question" },
  { key: "?", desc: "Toggle this shortcut reference" },
];

export function ShortcutModal({ open, onClose }: ShortcutModalProps) {
  const boxRef = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if (!open || !boxRef.current) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) return;
      gsap.fromTo(
        boxRef.current,
        { autoAlpha: 0, y: 10 },
        { autoAlpha: 1, y: 0, duration: 0.2, ease: "power2.out" }
      );
    },
    { dependencies: [open] }
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-5"
      style={{ background: "rgba(17, 17, 16, 0.78)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-heading"
      onClick={onClose}
    >
      <div
        ref={boxRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[420px] rounded-[8px] border p-6"
        style={{ background: "var(--panel)", borderColor: "var(--border-strong)" }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id="shortcuts-heading" className="font-display m-0 text-[18px]">
            Keyboard controls
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="btn-inst btn-inst--ghost !min-h-[32px] !px-2.5 !text-[12px]"
          >
            Close
          </button>
        </div>

        <div className="rule-list text-[14px]">
          {SHORTCUTS.map((s) => (
            <div key={s.key} className="flex items-center justify-between gap-4 py-2.5">
              <span style={{ color: "var(--text-secondary)" }}>{s.desc}</span>
              <kbd className="keycap flex-none">{s.key}</kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
