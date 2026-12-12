"use client";

type Progress = { ratio: number; detail: string };

type Chunk = { text?: string; timestamp?: [number, number | null] };

type WorkerReply = {
  id?: number;
  ok?: boolean;
  type?: string;
  error?: string;
  result?: { text?: string; chunks?: Chunk[] };
};

const SLICE_SAMPLES = 16000 * 115;
const WORKER_URL = "/__shipsite/media/worker.mjs";

let workerSingleton: Worker | null = null;
let loaded = false;
let nextId = 1;

function worker(): Worker {
  if (!workerSingleton) {
    workerSingleton = new Worker(WORKER_URL, { type: "module" });
  }
  return workerSingleton;
}

function call(message: { type?: "load"; audio?: Float32Array }, timeoutMs: number): Promise<WorkerReply> {
  const id = nextId++;
  const w = worker();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      w.removeEventListener("message", onMessage);
      reject(new Error("Transcription timed out"));
    }, timeoutMs);
    function onMessage(event: MessageEvent<WorkerReply>) {
      const data = event.data;
      if (!data || data.id !== id) return;
      if (data.type === "progress") return;
      window.clearTimeout(timer);
      w.removeEventListener("message", onMessage);
      resolve(data);
    }
    w.addEventListener("message", onMessage);
    const payload: { id: number; type?: "load"; audio?: Float32Array } = { id };
    if (message.type) payload.type = message.type;
    if (message.audio) payload.audio = message.audio;
    w.postMessage(payload, message.audio ? [message.audio.buffer] : []);
  });
}

async function loadWorker(): Promise<void> {
  if (loaded) return;
  const reply = await call({ type: "load" }, 180_000);
  if (reply.ok !== true || reply.type !== "loaded") {
    throw new Error(reply.error || "Model failed to load");
  }
  loaded = true;
}

function linesFrom(reply: WorkerReply, offsetSec: number): { start: number; end: number; text: string }[] {
  const chunks = reply.result?.chunks ?? [];
  const lines = chunks
    .map((c) => ({
      start: (c.timestamp?.[0] ?? 0) + offsetSec,
      end: (c.timestamp?.[1] ?? (c.timestamp?.[0] ?? 0) + 2) + offsetSec,
      text: (c.text ?? "").replace(/\s+/g, " ").trim(),
    }))
    .filter((l) => l.text.length > 0);
  if (!lines.length && (reply.result?.text ?? "").trim()) {
    lines.push({
      start: offsetSec,
      end: offsetSec + 2,
      text: (reply.result?.text ?? "").replace(/\s+/g, " ").trim(),
    });
  }
  return lines;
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

export async function transcribeMedia(file: File, onProgress: (p: Progress) => void): Promise<{ start: number; end: number; text: string }[]> {
  onProgress({ ratio: 0.04, detail: "Reading the file" });
  const audio = await fileTo16k(file);
  onProgress({ ratio: 0.12, detail: "Loading the speech model" });
  await loadWorker();
  const sliceCount = Math.max(1, Math.ceil(audio.length / SLICE_SAMPLES));
  const lines: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < sliceCount; i++) {
    const startSample = i * SLICE_SAMPLES;
    const slice = audio.subarray(startSample, Math.min(audio.length, startSample + SLICE_SAMPLES));
    const copy = new Float32Array(slice);
    onProgress({ ratio: 0.3 + (0.65 * i) / sliceCount, detail: "Transcribing" });
    const reply = await call({ audio: copy }, 180_000);
    if (reply.ok === false && reply.error === "No speech detected") continue;
    if (reply.ok === false) throw new Error(reply.error || "Transcription failed");
    lines.push(...linesFrom(reply, startSample / 16000));
  }
  onProgress({ ratio: 1, detail: "Done" });
  return lines;
}
