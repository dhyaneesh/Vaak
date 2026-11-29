import { useEffect, useRef, useState } from "react";
import gsap from "gsap";

interface AudioReplayCardProps {
  label: string;
  transcript: string;
  audioUrl: string | null;
  accent?: boolean;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function AudioReplayCard({
  label,
  transcript,
  audioUrl,
  accent = false,
}: AudioReplayCardProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
    if (fillRef.current) gsap.set(fillRef.current, { scaleX: 0 });
  }, [audioUrl]);

  const handleToggle = () => {
    const audio = audioRef.current;
    if (!audio || !audioUrl) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
    } else {
      audio
        .play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;
    setCurrent(audio.currentTime);
    const ratio = audio.duration > 0 ? audio.currentTime / audio.duration : 0;
    if (fillRef.current) {
      gsap.to(fillRef.current, {
        scaleX: Math.max(0, Math.min(1, ratio)),
        duration: 0.12,
        ease: "none",
        overwrite: "auto",
      });
    }
  };

  return (
    <div
      className="flex h-full flex-col justify-between gap-4 rounded-[8px] border p-4"
      style={{
        background: "var(--surface)",
        borderColor: accent ? "var(--accent)" : "var(--border)",
      }}
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className="tech-label"
            style={{ color: accent ? "var(--accent)" : "var(--text-muted)" }}
          >
            {label}
          </span>
          <span className="font-mono-meta text-[11px]" style={{ color: "var(--text-muted)" }}>
            {audioUrl ? `${formatClock(current)} / ${formatClock(duration)}` : "TEXT ONLY"}
          </span>
        </div>

        <p
          className="m-0 text-[15px] leading-[1.6]"
          style={{ color: accent ? "var(--text-primary)" : "var(--text-secondary)" }}
        >
          “{transcript || "No transcript captured."}”
        </p>
      </div>

      {audioUrl && (
        <div
          className="flex items-center gap-3 rounded-[6px] border px-3 py-2"
          style={{ borderColor: "var(--border)", background: "var(--canvas)" }}
        >
          <button
            type="button"
            onClick={handleToggle}
            aria-pressed={playing}
            aria-label={playing ? `Pause ${label}` : `Play ${label}`}
            className="grid h-9 w-9 flex-none cursor-pointer place-items-center rounded-[4px] border text-[12px]"
            style={{
              borderColor: playing ? "var(--accent)" : "var(--border-strong)",
              background: playing ? "var(--accent)" : "var(--surface)",
              color: playing ? "var(--accent-foreground)" : "var(--text-primary)",
            }}
          >
            {playing ? "❚❚" : "▶"}
          </button>
          <div
            className="h-[3px] flex-1 overflow-hidden rounded-full"
            style={{ background: "var(--border-strong)" }}
          >
            <div
              ref={fillRef}
              className="h-full w-full origin-left"
              style={{
                background: "var(--accent)",
                transform: "scaleX(0)",
                willChange: "transform",
              }}
            />
          </div>
          <audio
            ref={audioRef}
            src={audioUrl}
            preload="metadata"
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onTimeUpdate={handleTimeUpdate}
            onEnded={() => {
              setPlaying(false);
              if (fillRef.current) gsap.set(fillRef.current, { scaleX: 1 });
            }}
          />
        </div>
      )}
    </div>
  );
}
