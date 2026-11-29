/**
 * Web Audio PCM WAV Recorder + Live AnalyserNode RMS/Spectrum Monitor
 * - Produces valid 16-bit mono PCM WAV Blobs (accepted by FastAPI wave.open and browser <audio>)
 * - Streams real-time RMS level and 24-bin spectrum for GSAP quickTo/scaleY visuals
 * - Tracks Hostel Noise floor (> threshold for 3s or 2 false VAD starts)
 * - Enforces hard 30s recording cap per Sarvam REST STT contract
 */

export interface AudioFrameStats {
  rms: number;
  dbfs: number;
  bins: number[]; // 56 normalized values in [0, 1] for Vaak Signal
  elapsedSeconds: number;
}

export interface RecorderCallbacks {
  onFrame: (stats: AudioFrameStats) => void;
  onVoiceActivity?: (speaking: boolean, rms: number) => void;
  onHostelNoise?: (reason: "sustained-floor" | "false-starts", rms: number) => void;
  onMaxDuration?: () => void;
}

export interface RecordedClip {
  blob: Blob;
  url: string;
  durationSeconds: number;
}

const TARGET_SAMPLE_RATE = 16000;
const MAX_DURATION_SECONDS = 30;
const HOSTEL_NOISE_THRESHOLD = 0.085;
const HOSTEL_NOISE_MS = 3000;
const SPEECH_START_THRESHOLD = 0.045;
const SPEECH_STOP_THRESHOLD = 0.022;

function downsampleBuffer(
  buffer: Float32Array,
  inputRate: number,
  targetRate: number
): Int16Array {
  if (targetRate >= inputRate) {
    const out = new Int16Array(buffer.length);
    for (let i = 0; i < buffer.length; i++) {
      const s = Math.max(-1, Math.min(1, buffer[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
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

function encodeWav(chunks: Float32Array[], inputSampleRate: number): Blob {
  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.length;
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const pcm = downsampleBuffer(merged, inputSampleRate, TARGET_SAMPLE_RATE);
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
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  let byteOffset = 44;
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(byteOffset, pcm[i], true);
    byteOffset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

export class WavRecorder {
  private runId = 0;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private rafId: number | null = null;
  private startedAt = 0;
  private recording = false;
  private capturingPcm = false;
  private callbacks: RecorderCallbacks | null = null;

  // Hostel noise & VAD tracking
  private monitorNoise = false;
  private highNoiseSince: number | null = null;
  private noiseTriggered = false;
  private isSpeaking = false;
  private speechStartedAt = 0;
  private falseStarts = 0;
  private hasWordsCallback: (() => boolean) | null = null;

  async start(
    callbacks: RecorderCallbacks,
    options: {
      capturePcm: boolean;
      monitorNoise: boolean;
      hasWords?: () => boolean;
      noiseSuppression?: boolean;
    }
  ): Promise<void> {
    this.stopImmediate();
    const runId = this.runId;
    this.callbacks = callbacks;
    this.capturingPcm = options.capturePcm;
    this.monitorNoise = options.monitorNoise;
    this.hasWordsCallback = options.hasWords ?? null;
    this.chunks = [];
    this.highNoiseSince = null;
    this.noiseTriggered = false;
    this.isSpeaking = false;
    this.falseStarts = 0;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone API is unavailable in this browser.");
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: options.noiseSuppression ?? false,
        autoGainControl: true,
      },
    });
    if (this.runId !== runId) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();
    if (this.ctx.state === "suspended") await this.ctx.resume();
    if (this.runId !== runId) return;

    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.78;
    this.source.connect(this.analyser);

    // ScriptProcessorNode provides broad PCM WAV capture without external worklet build complexity
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (event) => {
      if (!this.recording || !this.capturingPcm) return;
      const input = event.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(input));
    };
    this.source.connect(this.processor);
    // Connect through silent gain so Chrome pumps onaudioprocess without echo feedback
    const silentGain = this.ctx.createGain();
    silentGain.gain.value = 0;
    this.processor.connect(silentGain);
    silentGain.connect(this.ctx.destination);

    this.startedAt = performance.now();
    this.recording = true;
    this.loop();
  }

  setCapturePcm(enabled: boolean): void {
    this.capturingPcm = enabled;
    if (enabled && this.chunks.length === 0) {
      this.startedAt = performance.now();
    }
  }

  setMonitorNoise(enabled: boolean): void {
    this.monitorNoise = enabled;
    if (!enabled) {
      this.highNoiseSince = null;
      this.falseStarts = 0;
    }
  }

  private loop = (): void => {
    if (!this.recording || !this.analyser || !this.callbacks) return;

    const timeData = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(timeData);
    let sumSq = 0;
    for (let i = 0; i < timeData.length; i++) sumSq += timeData[i] * timeData[i];
    const rms = Math.sqrt(sumSq / timeData.length);
    const dbfs = Math.max(-60, Math.min(0, 20 * Math.log10(Math.max(rms, 1e-4))));

    const freqData = new Uint8Array(this.analyser.frequencyBinCount);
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
    this.callbacks.onFrame({ rms, dbfs, bins, elapsedSeconds });
    if (!this.recording) return;

    // VAD transitions & false-start detection
    if (!this.isSpeaking && rms >= SPEECH_START_THRESHOLD) {
      this.isSpeaking = true;
      this.speechStartedAt = now;
      this.callbacks.onVoiceActivity?.(true, rms);
    } else if (this.isSpeaking && rms < SPEECH_STOP_THRESHOLD) {
      this.isSpeaking = false;
      const burstMs = now - this.speechStartedAt;
      this.callbacks.onVoiceActivity?.(false, rms);

      // Short noise spike with no transcribed words counts as a false VAD trigger
      const hasWords = this.hasWordsCallback ? this.hasWordsCallback() : false;
      if (this.monitorNoise && !this.noiseTriggered && burstMs < 750 && !hasWords) {
        this.falseStarts += 1;
        if (this.falseStarts >= 2) {
          this.noiseTriggered = true;
          this.callbacks.onHostelNoise?.("false-starts", rms);
        }
      }
    }

    // Sustained ambient floor check (3 seconds continuous high RMS with no words)
    if (this.monitorNoise && !this.noiseTriggered) {
      const hasWords = this.hasWordsCallback ? this.hasWordsCallback() : false;
      if (rms >= HOSTEL_NOISE_THRESHOLD && !hasWords) {
        if (this.highNoiseSince === null) {
          this.highNoiseSince = now;
        } else if (now - this.highNoiseSince >= HOSTEL_NOISE_MS) {
          this.noiseTriggered = true;
          this.callbacks.onHostelNoise?.("sustained-floor", rms);
        }
      } else {
        this.highNoiseSince = null;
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
    const durationSeconds = Math.max(0.2, Math.min(MAX_DURATION_SECONDS, (performance.now() - this.startedAt) / 1000));
    const savedChunks = this.chunks.slice();
    this.stopImmediate();

    if (savedChunks.length === 0) return null;
    const blob = encodeWav(savedChunks, sampleRate);
    const url = URL.createObjectURL(blob);
    return { blob, url, durationSeconds };
  }

  stopImmediate(): void {
    this.runId += 1;
    this.recording = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.processor?.disconnect();
    this.source?.disconnect();
    this.analyser?.disconnect();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
    }
    if (this.ctx && this.ctx.state !== "closed") {
      this.ctx.close().catch(() => {});
    }
    this.processor = null;
    this.source = null;
    this.analyser = null;
    this.stream = null;
    this.ctx = null;
    this.chunks = [];
  }
}
