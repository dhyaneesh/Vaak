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
      className={`rail-card flex h-full flex-col justify-between gap-4 ${
        accent ? "rail-card--accent" : ""
      }`}
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span
            className="font-mono-meta text-[13px]"
            style={{ color: accent ? "var(--accent)" : "var(--muted)" }}
          >
            {label}
          </span>
          <span className="font-mono-meta text-[13px]" style={{ color: "var(--muted)" }}>
            {audioUrl ? `${formatClock(current)} / ${formatClock(duration)}` : "Text only"}
          </span>
        </div>

        <p
          className="m-0 text-[15px] leading-[1.55]"
          style={{ color: accent ? "var(--ink)" : "var(--muted)" }}
        >
          “{transcript || "No transcript captured."}”
        </p>
      </div>

      {audioUrl ? (
        <div
          className="flex items-center gap-3 rounded-[10px] border px-3 py-2.5"
          style={{ borderColor: "var(--line)", background: "var(--bg)" }}
        >
          <button
            type="button"
            onClick={handleToggle}
            aria-pressed={playing}
            aria-label={playing ? `Pause ${label}` : `Play ${label}`}
            className="grid h-11 w-11 flex-none cursor-pointer place-items-center rounded-full border text-[14px]"
            style={{
              borderColor: playing ? "var(--accent)" : "var(--line-strong)",
              background: playing ? "var(--accent)" : "var(--surface)",
              color: playing ? "var(--accent-ink)" : "var(--ink)",
            }}
          >
            {playing ? "❚❚" : "▶"}
          </button>
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full"
            style={{ background: "var(--line-strong)" }}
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
      ) : (
        <div
          className="rounded-[8px] border px-3 py-2 font-mono-meta text-[13px]"
          style={{ borderColor: "var(--line)", color: "var(--muted)" }}
        >
          Recorded via text fallback — use mic for audio replay.
        </div>
      )}
    </div>
  );
}
