import type { CalibrationStatus, MicCalibrationReport, MicMode } from "../types";

interface LevelMeterProps {
  dbfs: number; // [-60, 0]
  active: boolean;
  noisy: boolean;
  micMode: MicMode;
  onToggleTest?: () => void;
  testing?: boolean;
  calibrationStatus?: CalibrationStatus;
  calibrationProgress?: number; // 0..1
  calibrationRemaining?: number; // 5..0 seconds
  calibrationReport?: MicCalibrationReport | null;
}

const SEGMENTS = 24;
const TICKS = ["-60", "-48", "-36", "-24", "-12", "0"];

export function LevelMeter({
  dbfs,
  active,
  noisy,
  micMode,
  onToggleTest,
  testing = false,
  calibrationStatus = "idle",
  calibrationProgress = 0,
  calibrationRemaining = 0,
  calibrationReport = null,
}: LevelMeterProps) {
  const isCalibrating = calibrationStatus === "testing" || testing;
  const hasReport = !active && !isCalibrating && calibrationStatus === "done" && Boolean(calibrationReport);
  const isBlocked = !active && !isCalibrating && calibrationStatus === "blocked";

  const displayDbfs = active || isCalibrating
    ? Math.max(-60, Math.min(0, dbfs))
    : hasReport && calibrationReport
    ? Math.max(-60, Math.min(0, calibrationReport.avgDbfs))
    : -60;

  const showMeter = active || isCalibrating || hasReport;
  const normalized = showMeter ? (displayDbfs + 60) / 60 : 0;
  const litCount = Math.round(normalized * SEGMENTS);

  let signalLabel = "STANDBY";
  let signalColor = "var(--text-muted)";

  if (isCalibrating) {
    signalLabel = `TESTING 0${Math.max(1, calibrationRemaining)}S`;
    signalColor = noisy ? "var(--warning)" : "var(--accent)";
  } else if (active) {
    signalLabel = noisy ? "HIGH NOISE" : "SIGNAL OK";
    signalColor = noisy ? "var(--warning)" : "var(--success)";
  } else if (hasReport && calibrationReport) {
    if (calibrationReport.noiseLevel === "high") {
      signalLabel = "HIGH NOISE";
      signalColor = "var(--warning)";
    } else if (calibrationReport.noiseLevel === "moderate") {
      signalLabel = "MODERATE";
      signalColor = "var(--accent)";
    } else {
      signalLabel = "QUIET ROOM";
      signalColor = "var(--success)";
    }
  } else if (isBlocked) {
    signalLabel = "MIC BLOCKED";
    signalColor = "var(--warning)";
  }

  const noiseText = isCalibrating || active
    ? noisy
      ? "High"
      : "Low"
    : hasReport && calibrationReport
    ? calibrationReport.noiseLevel === "high"
      ? "High"
      : calibrationReport.noiseLevel === "moderate"
      ? "Moderate"
      : "Low"
    : "—";

  const noiseColor =
    (isCalibrating || active ? noisy : calibrationReport?.noiseLevel === "high")
      ? "var(--warning)"
      : calibrationReport?.noiseLevel === "low"
      ? "var(--success)"
      : "var(--text-primary)";

  const autoMatched =
    hasReport && calibrationReport && calibrationReport.recommendedMode === micMode;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="tech-label">INPUT 01 / MICROPHONE</span>
        <span
          className="inline-flex items-center gap-1.5 font-mono-meta text-[11px] tracking-[0.06em]"
          style={{ color: signalColor }}
          data-testid="mic-status-label"
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${isCalibrating ? "animate-pulse" : ""}`}
            style={{ background: signalColor }}
          />
          {signalLabel}
        </span>
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <div className="font-mono-meta text-[24px] font-medium leading-none tracking-[-0.02em]">
          {showMeter ? `${displayDbfs.toFixed(1)}` : "—"}
          <span className="ml-1.5 text-[12px] font-normal" style={{ color: "var(--text-muted)" }}>
            dBFS{hasReport ? " avg" : ""}
          </span>
        </div>
        {onToggleTest && (
          <button
            type="button"
            onClick={onToggleTest}
            className="btn-inst btn-inst--ghost !min-h-[30px] !px-2.5 !text-[12px] font-mono-meta"
          >
            {isCalibrating ? "Stop" : hasReport ? "Retest (5s)" : "Test mic (5s)"}
          </button>
        )}
      </div>

      {isCalibrating && (
        <div
          className="h-[2px] w-full overflow-hidden rounded-full"
          style={{ background: "var(--surface-raised)" }}
          aria-hidden="true"
        >
          <div
            className="h-full transition-[width] duration-100 ease-linear"
            style={{
              width: `${Math.round(Math.max(0, Math.min(1, calibrationProgress)) * 100)}%`,
              background: noisy ? "var(--warning)" : "var(--accent)",
            }}
          />
        </div>
      )}

      <div>
        <div
          className="grid gap-[3px]"
          style={{ gridTemplateColumns: `repeat(${SEGMENTS}, minmax(0, 1fr))` }}
          role="meter"
          aria-label="Microphone input level in dBFS"
          aria-valuemin={-60}
          aria-valuemax={0}
          aria-valuenow={Math.round(displayDbfs)}
        >
          {Array.from({ length: SEGMENTS }).map((_, i) => {
            const isLit = i < litCount;
            let bg = "var(--surface-raised)";
            if (isLit) {
              if (i >= SEGMENTS - 3) bg = "var(--danger)";
              else if (i >= SEGMENTS - 7) bg = "var(--warning)";
              else bg = "var(--accent)";
            }
            return (
              <span
                key={i}
                className="h-[10px] rounded-[2px] transition-colors duration-75"
                style={{ background: bg }}
              />
            );
          })}
        </div>
        <div className="mt-1.5 flex justify-between font-mono-meta text-[10px]" style={{ color: "var(--text-muted)" }}>
          {TICKS.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>

      <div className="rule-list text-[13px]">
        <div className="flex items-center justify-between py-2">
          <span style={{ color: "var(--text-muted)" }}>Background noise</span>
          <span style={{ color: noiseColor }}>{noiseText}</span>
        </div>
        {hasReport && calibrationReport && (
          <div className="flex items-center justify-between py-2">
            <span style={{ color: "var(--text-muted)" }}>Peak level</span>
            <span className="font-mono-meta text-[12px]">
              {calibrationReport.peakDbfs.toFixed(1)} dBFS
            </span>
          </div>
        )}
        <div className="flex items-center justify-between py-2">
          <span style={{ color: "var(--text-muted)" }}>Voice detection</span>
          <span>
            {micMode === "vad" ? "Hands-free" : "Hold-to-speak"}
            {autoMatched ? " (auto)" : ""}
          </span>
        </div>
      </div>

      {hasReport && calibrationReport && (
        <div
          data-testid="mic-calibration-report"
          className="rounded-[6px] border px-3 py-2.5 text-[12px] leading-[1.45]"
          style={{
            borderColor:
              calibrationReport.noiseLevel === "high"
                ? "rgba(214, 182, 120, 0.45)"
                : "var(--border-strong)",
            background:
              calibrationReport.noiseLevel === "high"
                ? "rgba(214, 182, 120, 0.08)"
                : "var(--surface)",
            color:
              calibrationReport.noiseLevel === "high"
                ? "var(--warning)"
                : "var(--text-secondary)",
          }}
        >
          {calibrationReport.noiseLevel === "high"
            ? `High room noise (${calibrationReport.avgDbfs.toFixed(0)} dBFS). Hold-to-speak selected automatically.`
            : calibrationReport.noiseLevel === "moderate"
            ? `Moderate room noise (${calibrationReport.avgDbfs.toFixed(0)} dBFS). Hands-free selected automatically.`
            : `Quiet room (${calibrationReport.avgDbfs.toFixed(0)} dBFS). Hands-free selected automatically.`}
        </div>
      )}

      {isBlocked && (
        <div
          className="rounded-[6px] border px-3 py-2 text-[12px] leading-[1.45]"
          style={{
            borderColor: "var(--border-strong)",
            background: "var(--surface)",
            color: "var(--text-muted)",
          }}
        >
          Allow microphone access, then run the 5s check.
        </div>
      )}
    </div>
  );
}
