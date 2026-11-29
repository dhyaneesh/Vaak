import type { SessionPhase } from "../types";

export type LedKind =
  | "standby"
  | "ready"
  | "recording"
  | "processing"
  | "speaking"
  | "complete";

export function phaseToLed(phase: SessionPhase): { kind: LedKind; label: string } {
  switch (phase) {
    case "IDLE":
      return { kind: "standby", label: "STANDBY" };
    case "ASKING":
      return { kind: "speaking", label: "COACH SPEAKING" };
    case "BUFFER_3S":
      return { kind: "ready", label: "READY" };
    case "LISTENING":
    case "REPEAT_LISTEN":
      return { kind: "recording", label: "RECORDING" };
    case "THINKING":
      return { kind: "processing", label: "PROCESSING" };
    case "COACHING":
      return { kind: "complete", label: "REVIEW" };
    case "SCORECARD":
      return { kind: "complete", label: "COMPLETE" };
  }
}

const LED_COLOR: Record<LedKind, string> = {
  standby: "var(--text-muted)",
  ready: "var(--accent)",
  recording: "var(--recording)",
  processing: "var(--info)",
  speaking: "var(--accent)",
  complete: "var(--success)",
};

interface StatusLEDProps {
  kind: LedKind;
  label: string;
}

export function StatusLED({ kind, label }: StatusLEDProps) {
  const color = LED_COLOR[kind];
  const isRecording = kind === "recording";

  return (
    <span
      className="inline-flex items-center gap-2 font-mono-meta text-[11px] tracking-[0.06em]"
      style={{ color: isRecording ? "var(--recording)" : "var(--text-secondary)" }}
    >
      <span
        aria-hidden="true"
        className={isRecording ? "h-2 w-2 rounded-[2px]" : "h-2 w-2 rounded-full"}
        style={{
          background: color,
          boxShadow: isRecording ? "0 0 0 3px rgba(228, 130, 120, 0.2)" : undefined,
        }}
      />
      <span>{label}</span>
    </span>
  );
}
