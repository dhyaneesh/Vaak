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

export class VoiceSpeaker {
  private currentAudio: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;

  stop(): void {
    if (this.currentAudio) {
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

  async speak(text: string, audioBase64?: string | null): Promise<void> {
    this.stop();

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
          const audio = new Audio(url);
          this.currentAudio = audio;
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error("Audio decode failed"));
          audio.play().catch(reject);
        });
        return;
      } catch {
        this.stop();
        // Degrade gracefully to browser speechSynthesis
      }
    }

    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

    await new Promise<void>((resolve) => {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "en-IN";
      utter.rate = 1.02;
      const voices = window.speechSynthesis.getVoices();
      const indian = voices.find((v) => v.lang.toLowerCase().includes("en-in"));
      if (indian) utter.voice = indian;
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      window.speechSynthesis.speak(utter);
    });
  }
}
