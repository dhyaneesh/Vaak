/**
 * Browser SpeechRecognition (en-IN) + TTS Audio Playback Controller
 * - Supports base64 MP3 audio from Sarvam Bulbul v4 / Edge-TTS with instant fallback to window.speechSynthesis
 * - Exposes stopSpeaking() for immediate zero-latency Barge-In
 */

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export class TranscriptListener {
  private rec: SpeechRecognitionInstance | null = null;
  private active = false;
  private finalText = "";
  private confidences: number[] = [];

  start(
    onUpdate: (transcript: string, avgConfidence: number | null) => void,
    onError?: (code: string) => void
  ): boolean {
    this.stop();
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return false;

    const rec = new Ctor();
    rec.lang = "en-IN";
    rec.continuous = true;
    rec.interimResults = true;
    this.finalText = "";
    this.confidences = [];
    this.active = true;
    this.rec = rec;

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const alt = res[0];
        if (!alt) continue;
        if (res.isFinal) {
          this.finalText = `${this.finalText} ${alt.transcript}`.trim();
          if (typeof alt.confidence === "number" && alt.confidence > 0) {
            this.confidences.push(alt.confidence);
          }
        } else {
          interim = `${interim} ${alt.transcript}`.trim();
        }
      }
      const combined = `${this.finalText} ${interim}`.trim();
      const avg =
        this.confidences.length > 0
          ? this.confidences.reduce((a, b) => a + b, 0) / this.confidences.length
          : null;
      onUpdate(combined, avg);
    };

    rec.onerror = (e) => {
      if (e.error !== "no-speech" && e.error !== "aborted") {
        onError?.(e.error);
      }
    };

    rec.onend = () => {
      // Auto-restart while listening session is active (Chrome stops after silence bursts)
      if (this.active && this.rec === rec) {
        try {
          rec.start();
        } catch {
          // ignore if already stopped
        }
      }
    };

    try {
      rec.start();
      return true;
    } catch {
      this.active = false;
      this.rec = null;
      return false;
    }
  }

  stop(): void {
    this.active = false;
    if (this.rec) {
      const target = this.rec;
      this.rec = null;
      target.onend = null;
      target.onresult = null;
      target.onerror = null;
      try {
        target.stop();
      } catch {
        // ignore
      }
    }
  }
}

export interface SpeakOptions {
  rate?: number;
  onStart?: () => void;
  onEnd?: () => void;
}

export interface SequenceStep {
  text: string;
  audioBase64?: string | null;
  rate?: number;
  pauseAfterMs?: number;
  onStart?: () => void;
  onEnd?: () => void;
}

export class VoiceSpeaker {
  private currentAudio: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;
  private pauseTimer: number | null = null;
  private playToken = 0;
  private finishPlayback: (() => void) | null = null;

  stop(): void {
    this.playToken += 1;
    if (this.pauseTimer !== null) {
      window.clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    this.stopCurrentElement();
    this.finishPlayback?.();
    this.finishPlayback = null;
  }

  private stopCurrentElement(): void {
    if (this.currentAudio) {
      this.currentAudio.onended = null;
      this.currentAudio.onerror = null;
      this.currentAudio.pause();
      this.currentAudio.src = "";
      this.currentAudio = null;
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
      this.currentUrl = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  async speak(
    text: string,
    audioBase64?: string | null,
    options?: SpeakOptions
  ): Promise<void> {
    this.stop();
    const token = this.playToken;
    await this.playOne(token, text, audioBase64, options);
  }

  async speakSequence(steps: SequenceStep[]): Promise<void> {
    this.stop();
    const token = this.playToken;

    for (let i = 0; i < steps.length; i++) {
      if (this.playToken !== token) return;
      const step = steps[i];
      await this.playOne(token, step.text, step.audioBase64, {
        rate: step.rate,
        onStart: step.onStart,
        onEnd: step.onEnd,
      });
      if (this.playToken !== token) return;
      if (step.pauseAfterMs && step.pauseAfterMs > 0 && i < steps.length - 1) {
        await new Promise<void>((resolve) => {
          this.finishPlayback = resolve;
          this.pauseTimer = window.setTimeout(() => {
            this.pauseTimer = null;
            resolve();
          }, step.pauseAfterMs);
        });
      }
    }
  }

  private async playOne(
    token: number,
    text: string,
    audioBase64?: string | null,
    options?: SpeakOptions
  ): Promise<void> {
    if (this.playToken !== token) return;
    const rate = options?.rate ?? 1.0;
    options?.onStart?.();

    if (audioBase64) {
      try {
        const binary = atob(audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const mime =
          bytes[0] === 0x52 && bytes[1] === 0x49 ? "audio/wav" : "audio/mpeg";
        const blob = new Blob([bytes], { type: mime });
        const url = URL.createObjectURL(blob);
        this.currentUrl = url;

        await new Promise<void>((resolve, reject) => {
          this.finishPlayback = resolve;
          const audio = new Audio(url);
          const pitched = audio as HTMLAudioElement & {
            preservesPitch?: boolean;
            webkitPreservesPitch?: boolean;
            mozPreservesPitch?: boolean;
          };
          pitched.preservesPitch = true;
          pitched.webkitPreservesPitch = true;
          pitched.mozPreservesPitch = true;
          audio.playbackRate = rate;
          this.currentAudio = audio;
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error("Audio decode failed"));
          audio.play().catch(reject);
        });
        if (this.playToken !== token) return;
        this.finishPlayback = null;
        this.stopCurrentElement();
        options?.onEnd?.();
        return;
      } catch {
        if (this.playToken !== token) return;
        this.finishPlayback = null;
        this.stopCurrentElement();
        // Degrade gracefully to browser speechSynthesis
      }
    }

    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      if (this.playToken === token) options?.onEnd?.();
      return;
    }

    await new Promise<void>((resolve) => {
      this.finishPlayback = resolve;
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "en-IN";
      utter.rate = Math.max(0.65, Math.min(1.2, rate));
      const voices = window.speechSynthesis.getVoices();
      const indian = voices.find((v) => v.lang.toLowerCase().includes("en-in"));
      if (indian) utter.voice = indian;
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });

    if (this.playToken === token) {
      this.finishPlayback = null;
      options?.onEnd?.();
    }
  }
}
