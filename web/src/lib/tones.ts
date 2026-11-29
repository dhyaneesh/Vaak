/**
 * Vaak / Field System — Optional Subtle Hardware Audio Cues
 * Uses Web Audio API oscillators (zero external files, zero network).
 * Never played while PCM mic capture is active so recordings stay clean.
 */

type ToneEvent = "start" | "stop" | "coach" | "complete" | "error";

let sharedCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === "closed") {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function playNotes(notes: Array<{ freq: number; delay: number; dur: number; gain?: number }>) {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  for (const n of notes) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(n.freq, now + n.delay);
    const peak = n.gain ?? 0.045;
    g.gain.setValueAtTime(0.0001, now + n.delay);
    g.gain.exponentialRampToValueAtTime(peak, now + n.delay + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + n.delay + n.dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now + n.delay);
    osc.stop(now + n.delay + n.dur + 0.02);
  }
}

export function playFieldTone(event: ToneEvent, enabled: boolean): void {
  if (!enabled) return;
  try {
    switch (event) {
      case "start":
        playNotes([
          { freq: 440, delay: 0, dur: 0.08 },
          { freq: 587.33, delay: 0.06, dur: 0.1 },
        ]);
        break;
      case "stop":
        playNotes([
          { freq: 523.25, delay: 0, dur: 0.08 },
          { freq: 392.0, delay: 0.06, dur: 0.11 },
        ]);
        break;
      case "coach":
        playNotes([
          { freq: 493.88, delay: 0, dur: 0.11, gain: 0.035 },
          { freq: 659.25, delay: 0.09, dur: 0.14, gain: 0.035 },
        ]);
        break;
      case "complete":
        playNotes([
          { freq: 440, delay: 0, dur: 0.1, gain: 0.035 },
          { freq: 554.37, delay: 0.08, dur: 0.1, gain: 0.035 },
          { freq: 659.25, delay: 0.16, dur: 0.18, gain: 0.04 },
        ]);
        break;
      case "error":
        playNotes([{ freq: 246.94, delay: 0, dur: 0.16, gain: 0.04 }]);
        break;
    }
  } catch {
    // AudioContext blocked or unsupported — degrade silently
  }
}
