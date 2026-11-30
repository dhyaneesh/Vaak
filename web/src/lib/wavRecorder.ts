/**
 * Neural Hands-Free Speech Pipeline:
 * 1. RNNoise WASM AudioWorklet (@timephy/rnnoise-wasm) for real-time noise suppression
 * 2. Silero VAD v5 (@ricky0123/vad-web + onnxruntime-web) for neural speech detection & 16kHz PCM
 * 3. Live AnalyserNode dBFS + 56-bin spectrum for Vaak Signal visuals
 * 4. Automatic fallback to Web Audio RMS capture if AudioWorklet / WASM is unavailable
 * 5. Produces 16-bit mono 16kHz PCM WAV Blobs + ~96ms Int16 PCM chunks for real-time STT streaming
 */

import type { MicVAD } from "@ricky0123/vad-web";
import { NoiseSuppressorWorklet_Name } from "@timephy/rnnoise-wasm";
import NoiseSuppressorWorkletUrl from "@timephy/rnnoise-wasm/NoiseSuppressorWorklet?worker&url";

export interface AudioFrameStats {
  rms: number;
  dbfs: number;
  bins: number[]; // 56 normalized values in [0, 1] for Vaak Signal
  elapsedSeconds: number;
  speechProb: number; // Silero VAD v5 speech probability in [0, 1]
  denoiseActive: boolean;
  neuralVadActive: boolean;
}

export interface RecorderCallbacks {
  onFrame: (stats: AudioFrameStats) => void;
  onVoiceActivity?: (speaking: boolean, score: number) => void;
  onSpeechEnd?: (audio16k: Float32Array) => void;
  onPcm16kChunk?: (pcm16: Int16Array) => void;
  onHighNoiseAdapted?: () => void;
  onMaxDuration?: () => void;
}

export interface RecorderStartOptions {
  capturePcm: boolean;
  enableVad?: boolean;
  denoise?: boolean;
  noisyRoom?: boolean;
  bargeInMode?: boolean;
  redemptionMs?: number;
}

export interface RecordedClip {
  blob: Blob;
  url: string;
  durationSeconds: number;
}

const TARGET_SAMPLE_RATE = 16000;
const MAX_DURATION_SECONDS = 30;
const STREAM_CHUNK_SAMPLES = 1536; // 3 x 512 frames = 96ms @ 16kHz
const FALLBACK_SPEECH_START_RMS = 0.045;
const FALLBACK_SPEECH_STOP_RMS = 0.022;

function floatToInt16(buffer: Float32Array): Int16Array {
  const out = new Int16Array(buffer.length);
  for (let i = 0; i < buffer.length; i++) {
    const s = Math.max(-1, Math.min(1, buffer[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function downsampleToInt16(
  buffer: Float32Array,
  inputRate: number,
  targetRate: number
): Int16Array {
  if (targetRate >= inputRate) {
    return floatToInt16(buffer);
  }
  const ratio = inputRate / targetRate;
  const newLength = Math.max(1, Math.round(buffer.length / ratio));
  const result = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    result[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function encodeWavFromInt16(pcm: Int16Array): Blob {
  const dataBytes = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  let byteOffset = 44;
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(byteOffset, pcm[i], true);
    byteOffset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

function mergeFloatChunks(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export class WavRecorder {
  private runId = 0;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private rnnoiseNode: AudioWorkletNode | null = null;
  private denoisedDest: MediaStreamAudioDestinationNode | null = null;
  private analyser: AnalyserNode | null = null;
  private fallbackProcessor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private vad: MicVAD | null = null;

  private pcm16kChunks: Float32Array[] = [];
  private fallbackRawChunks: Float32Array[] = [];
  private streamStage: Float32Array = new Float32Array(STREAM_CHUNK_SAMPLES);
  private streamStageLen = 0;
  private timeData: Float32Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;

  private rafId: number | null = null;
  private startedAt = 0;
  private recording = false;
  private capturingPcm = false;
  private callbacks: RecorderCallbacks | null = null;

  // Neural pipeline state
  private denoiseActive = false;
  private neuralVadActive = false;
  private speechProb = 0;
  private isSpeaking = false;
  private misfireCount = 0;
  private adaptedToNoise = false;

  get isDenoiseActive(): boolean {
    return this.denoiseActive;
  }

  get isNeuralVadActive(): boolean {
    return this.neuralVadActive;
  }

  async start(
    callbacks: RecorderCallbacks,
    options: RecorderStartOptions
  ): Promise<void> {
    this.stopImmediate();
    const runId = this.runId;
    this.callbacks = callbacks;
    this.capturingPcm = options.capturePcm;
    this.pcm16kChunks = [];
    this.fallbackRawChunks = [];
    this.streamStageLen = 0;
    this.denoiseActive = false;
    this.neuralVadActive = false;
    this.speechProb = 0;
    this.isSpeaking = false;
    this.misfireCount = 0;
    this.adaptedToNoise = Boolean(options.noisyRoom);

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone API is unavailable in this browser.");
    }

    const wantDenoise = options.denoise ?? true;
    const wantVad = options.enableVad ?? false;

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        // Disable browser noise suppression when RNNoise is active to avoid double-suppression artifacts
        noiseSuppression: !wantDenoise,
        autoGainControl: true,
      },
    });
    if (this.runId !== runId) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

    try {
      this.ctx = new AudioCtx({ sampleRate: 48000 });
    } catch {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") await this.ctx.resume();
    if (this.runId !== runId) return;

    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;
    this.timeData = new Float32Array(this.analyser.fftSize);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

    // Stage 1: RNNoise WASM AudioWorklet (48kHz neural noise suppression)
    let processedStream: MediaStream = this.stream;
    let tapNode: AudioNode = this.source;

    if (wantDenoise && "audioWorklet" in this.ctx && typeof AudioWorkletNode === "function") {
      try {
        await this.ctx.audioWorklet.addModule(NoiseSuppressorWorkletUrl);
        if (this.runId !== runId || !this.ctx || !this.source) return;
        this.rnnoiseNode = new AudioWorkletNode(this.ctx, NoiseSuppressorWorklet_Name, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          channelCountMode: "explicit",
        });
        this.denoisedDest = this.ctx.createMediaStreamDestination();
        this.source.connect(this.rnnoiseNode);
        this.rnnoiseNode.connect(this.denoisedDest);
        this.rnnoiseNode.connect(this.analyser);
        processedStream = this.denoisedDest.stream;
        tapNode = this.rnnoiseNode;
        this.denoiseActive = true;
      } catch (err) {
        console.warn("[Vaak Audio] RNNoise worklet unavailable, using raw mic stream:", err);
        this.rnnoiseNode = null;
        this.denoisedDest = null;
        this.source.connect(this.analyser);
      }
    } else {
      this.source.connect(this.analyser);
    }

    this.startedAt = performance.now();
    this.recording = true;

    // Stage 2: Silero VAD v5 (ONNX Runtime Web WASM) on the denoised stream
    if (wantVad) {
      const startedNeural = await this.startSileroVad(runId, processedStream, options);
      if (this.runId !== runId) return;
      if (!startedNeural && this.capturingPcm) {
        this.attachFallbackPcmCapture(tapNode);
      }
    } else if (this.capturingPcm) {
      this.attachFallbackPcmCapture(tapNode);
    }

    this.loop();
  }

  private async startSileroVad(
    runId: number,
    processedStream: MediaStream,
    options: RecorderStartOptions
  ): Promise<boolean> {
    if (!this.ctx) return false;

    const bargeIn = Boolean(options.bargeInMode);
    const noisy = Boolean(options.noisyRoom);

    const positiveSpeechThreshold = bargeIn ? 0.78 : noisy ? 0.7 : 0.55;
    const negativeSpeechThreshold = bargeIn ? 0.52 : noisy ? 0.45 : 0.35;
    const minSpeechMs = bargeIn ? 260 : noisy ? 300 : 240;
    const redemptionMs = options.redemptionMs ?? (bargeIn ? 500 : noisy ? 1850 : 2000);
    const preSpeechPadMs = bargeIn ? 120 : 320;

    try {
      const { MicVAD: MicVADCtor } = await import("@ricky0123/vad-web");
      const vad = await MicVADCtor.new({
        model: "v5",
        baseAssetPath: "/vad/",
        onnxWASMBasePath: "/vad/",
        audioContext: this.ctx,
        getStream: async () => processedStream,
        pauseStream: async () => {},
        resumeStream: async () => processedStream,
        startOnLoad: true,
        positiveSpeechThreshold,
        negativeSpeechThreshold,
        minSpeechMs,
        redemptionMs,
        preSpeechPadMs,
        submitUserSpeechOnPause: false,
        ortConfig: (ort) => {
          ort.env.logLevel = "error";
          ort.env.wasm.numThreads = 1;
        },
        onFrameProcessed: (probs, frame16k) => {
          if (this.runId !== runId || !this.recording) return;
          this.speechProb = probs.isSpeech;
          if (this.capturingPcm) {
            const copy = new Float32Array(frame16k);
            this.pcm16kChunks.push(copy);
            this.pushToStreamStage(copy);
          }
        },
        onSpeechRealStart: () => {
          if (this.runId !== runId || !this.recording) return;
          this.isSpeaking = true;
          this.callbacks?.onVoiceActivity?.(true, this.speechProb);
        },
        onSpeechEnd: (audio16k) => {
          if (this.runId !== runId || !this.recording) return;
          this.isSpeaking = false;
          this.callbacks?.onVoiceActivity?.(false, 0);
          this.callbacks?.onSpeechEnd?.(audio16k);
        },
        onVADMisfire: () => {
          if (this.runId !== runId || !this.recording || bargeIn) return;
          this.misfireCount += 1;
          if (!this.adaptedToNoise && this.misfireCount >= 3) {
            this.adaptedToNoise = true;
            vad.setOptions({
              positiveSpeechThreshold: 0.74,
              negativeSpeechThreshold: 0.48,
              minSpeechMs: 320,
            });
            this.callbacks?.onHighNoiseAdapted?.();
          }
        },
      });

      if (this.runId !== runId) {
        vad.destroy().catch(() => {});
        return false;
      }

      this.vad = vad;
      this.neuralVadActive = true;
      return true;
    } catch (err) {
      console.warn("[Vaak Audio] Silero VAD v5 unavailable, falling back to RMS VAD:", err);
      this.neuralVadActive = false;
      return false;
    }
  }

  private attachFallbackPcmCapture(tapNode: AudioNode): void {
    if (!this.ctx) return;
    this.fallbackProcessor = this.ctx.createScriptProcessor(4096, 1, 1);
    const inputRate = this.ctx.sampleRate;
    this.fallbackProcessor.onaudioprocess = (event) => {
      if (!this.recording || !this.capturingPcm) return;
      const input = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input);
      this.fallbackRawChunks.push(copy);
      if (this.callbacks?.onPcm16kChunk) {
        this.callbacks.onPcm16kChunk(downsampleToInt16(copy, inputRate, TARGET_SAMPLE_RATE));
      }
    };
    tapNode.connect(this.fallbackProcessor);
    this.silentGain = this.ctx.createGain();
    this.silentGain.gain.value = 0;
    this.fallbackProcessor.connect(this.silentGain);
    this.silentGain.connect(this.ctx.destination);
  }

  private pushToStreamStage(frame16k: Float32Array): void {
    if (!this.callbacks?.onPcm16kChunk) return;
    let offset = 0;
    while (offset < frame16k.length) {
      const remainingSpace = STREAM_CHUNK_SAMPLES - this.streamStageLen;
      const take = Math.min(remainingSpace, frame16k.length - offset);
      this.streamStage.set(frame16k.subarray(offset, offset + take), this.streamStageLen);
      this.streamStageLen += take;
      offset += take;
      if (this.streamStageLen >= STREAM_CHUNK_SAMPLES) {
        this.callbacks.onPcm16kChunk(floatToInt16(this.streamStage));
        this.streamStageLen = 0;
      }
    }
  }

  setCapturePcm(enabled: boolean): void {
    this.capturingPcm = enabled;
    if (enabled && this.pcm16kChunks.length === 0 && this.fallbackRawChunks.length === 0) {
      this.startedAt = performance.now();
    }
  }

  private loop = (): void => {
    if (!this.recording || !this.analyser || !this.callbacks) return;

    const timeData = this.timeData ?? (this.timeData = new Float32Array(this.analyser.fftSize));
    this.analyser.getFloatTimeDomainData(timeData);
    let sumSq = 0;
    for (let i = 0; i < timeData.length; i++) sumSq += timeData[i] * timeData[i];
    const rms = Math.sqrt(sumSq / timeData.length);
    const dbfs = Math.max(-60, Math.min(0, 20 * Math.log10(Math.max(rms, 1e-4))));

    const freqData =
      this.freqData ?? (this.freqData = new Uint8Array(this.analyser.frequencyBinCount));
    this.analyser.getByteFrequencyData(freqData);
    const binCount = 56;
    const usable = Math.min(freqData.length, 96);
    const bins: number[] = [];
    for (let i = 0; i < binCount; i++) {
      const idx = Math.min(usable - 1, Math.floor((i / binCount) * usable));
      const val = (freqData[idx] || 0) / 220;
      bins.push(Math.min(1, val));
    }

    const now = performance.now();
    const elapsedSeconds = (now - this.startedAt) / 1000;
    this.callbacks.onFrame({
      rms,
      dbfs,
      bins,
      elapsedSeconds,
      speechProb: this.speechProb,
      denoiseActive: this.denoiseActive,
      neuralVadActive: this.neuralVadActive,
    });
    if (!this.recording) return;

    // Fallback RMS VAD only when Silero VAD v5 did not initialize
    if (!this.neuralVadActive && this.capturingPcm) {
      if (!this.isSpeaking && rms >= FALLBACK_SPEECH_START_RMS) {
        this.isSpeaking = true;
        this.callbacks.onVoiceActivity?.(true, rms);
      } else if (this.isSpeaking && rms < FALLBACK_SPEECH_STOP_RMS) {
        this.isSpeaking = false;
        this.callbacks.onVoiceActivity?.(false, rms);
      }
    }

    if (this.capturingPcm && elapsedSeconds >= MAX_DURATION_SECONDS) {
      this.callbacks.onMaxDuration?.();
      return;
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  stopAndEncode(): RecordedClip | null {
    const sampleRate = this.ctx?.sampleRate || 48000;
    const durationSeconds = Math.max(
      0.2,
      Math.min(MAX_DURATION_SECONDS, (performance.now() - this.startedAt) / 1000)
    );
    const saved16k = this.pcm16kChunks.slice();
    const savedFallback = this.fallbackRawChunks.slice();
    this.stopImmediate();

    let pcm: Int16Array | null = null;
    if (saved16k.length > 0) {
      pcm = floatToInt16(mergeFloatChunks(saved16k));
    } else if (savedFallback.length > 0) {
      pcm = downsampleToInt16(mergeFloatChunks(savedFallback), sampleRate, TARGET_SAMPLE_RATE);
    }

    if (!pcm || pcm.length === 0) return null;
    const blob = encodeWavFromInt16(pcm);
    const url = URL.createObjectURL(blob);
    return { blob, url, durationSeconds };
  }

  stopImmediate(): void {
    this.runId += 1;
    this.recording = false;
    this.speechProb = 0;
    this.isSpeaking = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.vad) {
      const toDestroy = this.vad;
      this.vad = null;
      toDestroy.destroy().catch(() => {});
    }

    try {
      this.fallbackProcessor?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    try {
      this.silentGain?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.rnnoiseNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.source?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.analyser?.disconnect();
    } catch {
      // ignore
    }

    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
    }
    if (this.ctx && this.ctx.state !== "closed") {
      this.ctx.close().catch(() => {});
    }

    this.fallbackProcessor = null;
    this.silentGain = null;
    this.rnnoiseNode = null;
    this.denoisedDest = null;
    this.source = null;
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
    this.stream = null;
    this.ctx = null;
    this.pcm16kChunks = [];
    this.fallbackRawChunks = [];
    this.streamStageLen = 0;
  }
}
