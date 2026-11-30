/**
 * Single-origin WebSocket client for Sarvam Realtime STT (/api/stt/stream).
 * - Streams 16kHz 16-bit mono PCM chunks from the RNNoise + Silero pipeline
 * - Receives live partial + final transcripts from Sarvam saaras:v4
 * - Degrades silently in Zero-Key Local Mode or on network disconnects
 */

import type { ComfortLanguage } from "../types";

export interface StreamCallbacks {
  onReady?: () => void;
  onTranscript: (fullText: string, isFinal: boolean) => void;
  onUnavailable?: (reason: string) => void;
}

const LANGUAGE_TO_BCP47: Record<ComfortLanguage, string> = {
  Hindi: "hi-IN",
  Tamil: "ta-IN",
  Telugu: "te-IN",
};

export class SarvamStreamClient {
  private ws: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private committedSegments: string[] = [];
  private currentPartial = "";
  private flushResolver: ((text: string) => void) | null = null;

  get isReady(): boolean {
    return this.ready && this.ws?.readyState === WebSocket.OPEN;
  }

  get transcript(): string {
    return [...this.committedSegments, this.currentPartial]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" ")
      .trim();
  }

  connect(
    options: { comfortLanguage: ComfortLanguage; isRepeat: boolean },
    callbacks: StreamCallbacks
  ): void {
    this.close();
    this.closed = false;
    this.ready = false;
    this.committedSegments = [];
    this.currentPartial = "";

    if (typeof window === "undefined" || typeof WebSocket === "undefined") {
      callbacks.onUnavailable?.("WebSocket unavailable");
      return;
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const lang = options.isRepeat
      ? "en-IN"
      : LANGUAGE_TO_BCP47[options.comfortLanguage] ?? "hi-IN";
    const params = new URLSearchParams({
      language_code: lang,
      mode: "transcribe",
    });
    const url = `${proto}//${window.location.host}/api/stt/stream?${params.toString()}`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      callbacks.onUnavailable?.("Failed to open WebSocket");
      return;
    }

    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onmessage = (event) => {
      if (this.closed || typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          text?: string;
          reason?: string;
        };
        if (msg.type === "ready") {
          this.ready = true;
          callbacks.onReady?.();
        } else if (msg.type === "partial" && typeof msg.text === "string") {
          this.currentPartial = msg.text.trim();
          const full = this.transcript;
          if (full) callbacks.onTranscript(full, false);
        } else if (msg.type === "final" && typeof msg.text === "string") {
          const seg = msg.text.trim();
          if (seg) this.committedSegments.push(seg);
          this.currentPartial = "";
          const full = this.transcript;
          if (full) callbacks.onTranscript(full, true);
          if (this.flushResolver) {
            const resolve = this.flushResolver;
            this.flushResolver = null;
            resolve(full);
          }
        } else if (msg.type === "unavailable") {
          this.ready = false;
          callbacks.onUnavailable?.(msg.reason || "Realtime STT unavailable");
          this.close();
        }
      } catch {
        // ignore malformed frame
      }
    };

    ws.onerror = () => {
      if (!this.closed) {
        this.ready = false;
        callbacks.onUnavailable?.("Realtime STT connection error");
      }
    };

    ws.onclose = () => {
      this.ready = false;
      if (this.flushResolver) {
        const resolve = this.flushResolver;
        this.flushResolver = null;
        resolve(this.transcript);
      }
    };
  }

  sendPcm(pcm16: Int16Array): void {
    if (!this.ready || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      const bytes = pcm16.buffer.slice(pcm16.byteOffset, pcm16.byteOffset + pcm16.byteLength);
      this.ws.send(bytes);
    } catch {
      // ignore transient send errors
    }
  }

  async flushAndClose(timeoutMs = 650): Promise<string> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.ready) {
      const text = this.transcript;
      this.close();
      return text;
    }

    const result = await new Promise<string>((resolve) => {
      const timer = window.setTimeout(() => {
        this.flushResolver = null;
        resolve(this.transcript);
      }, timeoutMs);

      this.flushResolver = (text) => {
        window.clearTimeout(timer);
        resolve(text);
      };

      try {
        this.ws?.send(JSON.stringify({ type: "flush" }));
      } catch {
        window.clearTimeout(timer);
        this.flushResolver = null;
        resolve(this.transcript);
      }
    });

    this.close();
    return result;
  }

  close(): void {
    this.closed = true;
    this.ready = false;
    if (this.flushResolver) {
      const resolve = this.flushResolver;
      this.flushResolver = null;
      resolve(this.transcript);
    }
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: "end" }));
        }
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
