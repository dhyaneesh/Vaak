import { useRef, useState } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";

interface ByokModalProps {
  open: boolean;
  currentKey: string;
  onSave: (key: string) => void;
  onClose: () => void;
}

export function ByokModal({ open, currentKey, onSave, onClose }: ByokModalProps) {
  const [draft, setDraft] = useState(currentKey);
  const dialogRef = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      if (!open || !dialogRef.current) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) return;
      gsap.fromTo(
        dialogRef.current,
        { autoAlpha: 0, y: 14, scale: 0.97 },
        { autoAlpha: 1, y: 0, scale: 1, duration: 0.24, ease: "power2.out" }
      );
    },
    { dependencies: [open] }
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center p-5"
      style={{ background: "rgba(0, 0, 0, 0.68)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="byok-heading"
    >
      <div
        ref={dialogRef}
        className="w-full max-w-[440px] rounded-[18px] border p-6"
        style={{ background: "#181818", borderColor: "var(--line-strong)" }}
      >
        <h2 id="byok-heading" className="font-display m-0 text-[22px] font-medium">
          Bring your own Sarvam API key
        </h2>
        <p className="mt-2 mb-4 text-[14px] leading-[1.5]" style={{ color: "var(--muted)" }}>
          Sent per request as <code className="font-mono-meta text-[#f2f2f2]">X-Sarvam-Key</code>{" "}
          and held in browser memory only. Leave blank to stay in Local Zero-Key mode.
        </p>

        <label
          htmlFor="sarvam-key-field"
          className="mb-2 block font-mono-meta text-[13px]"
          style={{ color: "var(--muted)" }}
        >
          Sarvam subscription key
        </label>
        <input
          id="sarvam-key-field"
          type="password"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="sk_... (optional)"
          autoFocus
          className="mb-5 h-[46px] w-full rounded-[6px] border px-3.5 font-mono-meta text-[14px]"
          style={{
            borderColor: "var(--line-strong)",
            background: "var(--bg)",
            color: "var(--ink)",
          }}
        />

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            className="vaak-btn vaak-btn--primary"
            onClick={() => onSave(draft.trim())}
          >
            Use key in memory
          </button>
          {currentKey && (
            <button
              type="button"
              className="vaak-btn vaak-btn--secondary"
              onClick={() => {
                setDraft("");
                onSave("");
              }}
            >
              Clear key
            </button>
          )}
          <button type="button" className="vaak-btn vaak-btn--secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
