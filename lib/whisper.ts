"use client";

type Progress = { ratio: number; detail: string };

type WorkerChunk = { text?: string; timestamp?: [number, number | null] };

type WorkerResponse = {
  id: number;
  ok?: boolean;
  type?: string;
  phase?: string;
  error?: string;
  result?: { text?: string; chunks?: WorkerChunk[] };
};

const MAX_SLICE_SAMPLES = 16000 * 115;

let workerInstance: Worker | null = null;
let loadPromise: Promise<Worker> | null = null;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (msg: WorkerResponse) => void; reject: (err: Error) => void; onProgress?: () => void }
>();

function resetWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  loadPromise = null;
  for (const entry of pending.values()) {
    entry.reject(new Error("worker_reset"));
  }
  pending.clear();
}

function getWorker(): Promise<Worker> {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const worker = new Worker("/__shipsite/media/worker.mjs", { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg.id !== "number") return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      if (msg.type === "progress") {
        entry.onProgress?.();
        return;
      }
      pending.delete(msg.id);
      if (msg.ok === false) {
        entry.reject(new Error(msg.error || "worker_error"));
      } else {
        entry.resolve(msg);
      }
    };
    worker.onerror = () => {
      resetWorker();
    };
    workerInstance = worker;
    const id = nextId++;
    await new Promise<WorkerResponse>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, type: "load" });
    });
    return worker;
  })();
  loadPromise.catch(() => {
    resetWorker();
  });
  return loadPromise;
}

function runWorkerSlice(
  worker: Worker,
  audio: Float32Array,
  onProgress?: () => void,
): Promise<WorkerResponse> {
  const id = nextId++;
  return new Promise<WorkerResponse>((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, audio }, [audio.buffer]);
  });
}

/**
 * Chromium and WebKit refuse to decode many AAC-in-MP4 tracks
 * (decodeAudioData and mediabunny both throw). ffmpeg.wasm extracts a
 * 16 kHz mono WAV, then decodeAudioData reads that. The worker is a
 * classic blob (no sibling imports) and evaluates the core from our origin.
 */
async function extractWithFfmpeg(file: File): Promise<Float32Array> {
  const root = "/runtime/ffmpeg";
  const metaRes = await fetch(`${root}/manifest.json`);
  if (!metaRes.ok) throw new Error("ffmpeg_manifest");
  const meta = (await metaRes.json()) as { parts: string[]; wasmBytes: number };
  const chunks = await Promise.all(
    meta.parts.map(async (name) => {
      const res = await fetch(`${root}/${name}`);
      if (!res.ok) throw new Error("ffmpeg_part");
      return new Uint8Array(await res.arrayBuffer());
    }),
  );
  const wasm = new Uint8Array(meta.wasmBytes);
  let off = 0;
  for (const chunk of chunks) {
    wasm.set(chunk, off);
    off += chunk.byteLength;
  }
  const workerSrc = await (await fetch(`${root}/ffmpeg-worker.js`)).text();
  if (workerSrc.includes("importScripts(")) throw new Error("ffmpeg_worker");
  const workerBlob = URL.createObjectURL(new Blob([workerSrc], { type: "text/javascript" }));
  const ffmpegMod = await import(/* webpackIgnore: true */ `${root}/ffmpeg.mjs`);
  const utilMod = await import(/* webpackIgnore: true */ `${root}/util.mjs`);
  const ffmpeg = new ffmpegMod.FFmpeg();
  await ffmpeg.load({
    classWorkerURL: workerBlob,
    coreURL: await utilMod.toBlobURL(`${root}/ffmpeg-core.js`, "text/javascript"),
    wasmURL: URL.createObjectURL(new Blob([wasm], { type: "application/wasm" })),
  });
  const fetchFile = utilMod.fetchFile;
  const name = file.name.replace(/[^\w.-]/g, "_") || "input.mp4";
  await ffmpeg.writeFile(name, await fetchFile(file));
  const code = await ffmpeg.exec(["-i", name, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", "out.wav"]);
  if (code !== 0) throw new Error("ffmpeg_extract");
  const wav = await ffmpeg.readFile("out.wav");
  const bytes = wav instanceof Uint8Array ? wav : new TextEncoder().encode(String(wav));
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(copy);
    return decoded.getChannelData(0).slice();
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

async function decodeToPcm(file: File): Promise<Float32Array> {
  const rate = 16000;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  try {
    const raw = await file.arrayBuffer();
    if (raw.byteLength < 12) throw new Error("no_audio");
    const decoded = await ctx.decodeAudioData(raw.slice(0));
    const length = Math.max(1, Math.ceil(decoded.duration * rate));
    const offline = new OfflineAudioContext(1, length, rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/**
 * decodeAudioData rejects most video containers (an MP4 with an AAC track).
 * Mediabunny demuxes the audio track and yields AudioBuffers the Web Audio
 * API can resample. A plain audio file still uses decodeAudioData.
 */
async function fileTo16k(file: File): Promise<Float32Array> {
  try {
    return await decodeToPcm(file);
  } catch {
    /* video containers fall through */
  }
  try {
    return await extractWithFfmpeg(file);
  } catch {
    /* last chance: a track the browser can demux itself */
  }
  const { Input, BlobSource, ALL_FORMATS, AudioBufferSink } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error("no_audio_track");
  const sink = new AudioBufferSink(track);
  const parts: Float32Array[] = [];
  let total = 0;
  for await (const { buffer } of sink.buffers()) {
    const length = Math.max(1, Math.ceil(buffer.duration * 16000));
    const offline = new OfflineAudioContext(1, length, 16000);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    const pcm = rendered.getChannelData(0).slice();
    parts.push(pcm);
    total += pcm.length;
  }
  input.dispose();
  if (!total) throw new Error("empty_audio");
  const audio = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    audio.set(part, offset);
    offset += part.length;
  }
  return audio;
}

export async function transcribeMedia(
  file: File,
  onProgress: (p: Progress) => void,
): Promise<{ start: number; end: number; text: string }[]> {
  onProgress({ ratio: 0.12, detail: "Decoding audio track…" });
  const audio = await fileTo16k(file);
  onProgress({ ratio: 0.35, detail: "Loading on-device Whisper model…" });
  const worker = await getWorker();

  const allLines: { start: number; end: number; text: string }[] = [];
  const totalSamples = audio.length;
  const totalSlices = Math.max(1, Math.ceil(totalSamples / MAX_SLICE_SAMPLES));

  for (let i = 0; i < totalSlices; i++) {
    const startSample = i * MAX_SLICE_SAMPLES;
    const endSample = Math.min(totalSamples, startSample + MAX_SLICE_SAMPLES);
    const slice = audio.slice(startSample, endSample);
    const offsetSec = startSample / 16000;
    const baseRatio = 0.4 + (i / totalSlices) * 0.52;
    onProgress({ ratio: baseRatio, detail: "Scanning audio stream for speech…" });

    try {
      const res = await runWorkerSlice(worker, slice, () => {
        onProgress({ ratio: Math.min(0.95, baseRatio + 0.15), detail: "Transcribing speech with Whisper…" });
      });
      const out = res.result;
      const chunks = out?.chunks ?? [];
      for (const c of chunks) {
        const text = (c.text ?? "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        const st = (c.timestamp?.[0] ?? 0) + offsetSec;
        const en = (c.timestamp?.[1] ?? (c.timestamp?.[0] ?? 0) + 2) + offsetSec;
        allLines.push({ start: st, end: Math.max(en, st), text });
      }
      if (!chunks.length && (out?.text ?? "").trim()) {
        allLines.push({
          start: offsetSec,
          end: endSample / 16000,
          text: (out?.text ?? "").replace(/\s+/g, " ").trim(),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "No speech detected") {
        continue;
      }
      throw err;
    }
  }

  onProgress({ ratio: 1, detail: "Formatting TXT, SRT & VTT cues…" });
  return allLines;
}
