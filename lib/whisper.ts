/**
 * Local transcription through the site's media Web Worker
 * (/__shipsite/media/worker.mjs). The page decodes the visitor's file to
 * 16 kHz mono PCM, then the worker runs the pinned Whisper model outside
 * the Next.js bundle (importing @xenova/transformers here never fetched
 * /runtime/whisper and failed before a single sample was scored).
 */

export type TranscriptLine = { start: number; end: number; text: string };

export type ProgressFn = (update: { ratio: number; detail: string }) => void;

type WorkerReply = {
  id?: number;
  ok?: boolean;
  type?: string;
  phase?: string;
  error?: string;
  result?: {
    text?: string;
    chunks?: Array<{ text?: string; timestamp?: [number | null, number | null] | null }>;
  };
};

const SLICE_SAMPLES = 16000 * 115;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (reply: WorkerReply) => void; reject: (err: Error) => void }>();

function mediaWorker(): Worker {
  if (worker) return worker;
  const created = new Worker("/__shipsite/media/worker.mjs", { type: "module" });
  created.onmessage = (event: MessageEvent<WorkerReply>) => {
    const msg = event.data;
    if (!msg || typeof msg.id !== "number") return;
    // Progress is a callback, never the answer to the request.
    if (msg.type === "progress") return;
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.ok === false) {
      waiter.reject(new Error(msg.error || "Transcription failed"));
      return;
    }
    waiter.resolve(msg);
  };
  created.onerror = () => {
    const err = new Error("Local transcription worker failed to start");
    for (const waiter of pending.values()) waiter.reject(err);
    pending.clear();
    worker = null;
  };
  worker = created;
  return created;
}

function post(payload: Record<string, unknown>, transfer?: Transferable[]): Promise<WorkerReply> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    mediaWorker().postMessage({ id, ...payload }, transfer ?? []);
  });
}

let loaded: Promise<void> | null = null;

function ensureLoaded(): Promise<void> {
  if (!loaded) {
    loaded = post({ type: "load" })
      .then((msg) => {
        if (msg.ok === false) throw new Error(msg.error || "Model failed to load");
        if (msg.type !== "loaded") throw new Error("Model failed to load");
      })
      .catch((err) => {
        loaded = null;
        throw err instanceof Error ? err : new Error(String(err));
      });
  }
  return loaded;
}

function linesFromResult(result: WorkerReply["result"], offsetSec: number): TranscriptLine[] {
  const chunks = result?.chunks;
  if (Array.isArray(chunks) && chunks.length) {
    return chunks
      .map((chunk) => {
        const text = String(chunk.text ?? "").replace(/\s+/g, " ").trim();
        if (!text) return null;
        const stamp = chunk.timestamp;
        const start = offsetSec + (typeof stamp?.[0] === "number" ? stamp[0] : 0);
        const end = offsetSec + (typeof stamp?.[1] === "number" ? stamp[1] : start - offsetSec + 2);
        return { start, end: Math.max(end, start), text };
      })
      .filter((line): line is TranscriptLine => line !== null);
  }
  const text = String(result?.text ?? "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  return [{ start: offsetSec, end: offsetSec, text }];
}

async function transcribeSlice(slice: Float32Array, offsetSec: number): Promise<TranscriptLine[]> {
  const copy = new Float32Array(slice);
  let reply: WorkerReply;
  try {
    reply = await post({ audio: copy }, [copy.buffer]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === "No speech detected") return [];
    throw err instanceof Error ? err : new Error(message);
  }
  return linesFromResult(reply.result, offsetSec);
}

export async function transcribePcm(audio: Float32Array, onProgress?: ProgressFn): Promise<TranscriptLine[]> {
  onProgress?.({ ratio: 0.08, detail: "Loading the on-device model" });
  await ensureLoaded();
  if (!audio.length) return [];
  const slices: Array<{ audio: Float32Array; offsetSec: number }> = [];
  if (audio.length > SLICE_SAMPLES) {
    for (let offset = 0; offset < audio.length; offset += SLICE_SAMPLES) {
      slices.push({ audio: audio.subarray(offset, offset + SLICE_SAMPLES), offsetSec: offset / 16000 });
    }
  } else {
    slices.push({ audio, offsetSec: 0 });
  }
  const lines: TranscriptLine[] = [];
  for (let i = 0; i < slices.length; i++) {
    onProgress?.({
      ratio: 0.15 + (i / slices.length) * 0.8,
      detail: slices.length > 1 ? `Transcribing part ${i + 1} of ${slices.length}` : "Transcribing",
    });
    lines.push(...(await transcribeSlice(slices[i].audio, slices[i].offsetSec)));
  }
  onProgress?.({ ratio: 1, detail: "Done" });
  return lines;
}

async function decodeToPcm(file: File): Promise<Float32Array | null> {
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  try {
    const buf = await file.arrayBuffer();
    const audio = await ctx.decodeAudioData(buf.slice(0));
    const sr = audio.sampleRate;
    const ch = audio.numberOfChannels;
    const outLen = Math.max(1, Math.round((audio.length * 16000) / sr));
    const out = new Float32Array(outLen);
    const channels: Float32Array[] = [];
    for (let c = 0; c < ch; c++) channels.push(audio.getChannelData(c));
    for (let i = 0; i < outLen; i++) {
      const src = Math.min(audio.length - 1, Math.floor((i * sr) / 16000));
      let sum = 0;
      for (let c = 0; c < ch; c++) sum += channels[c][src];
      out[i] = sum / ch;
    }
    return out;
  } catch {
    return null;
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

async function extractWithFfmpeg(file: File, onProgress?: ProgressFn): Promise<Float32Array | null> {
  try {
    // A static specifier here makes Turbopack parse @ffmpeg/ffmpeg's
    // `new URL(classWorkerURL, import.meta.url)` and fail the export build.
    // The string is assembled at runtime so the bundler never follows it.
    const ffmpegMod = await import(/* webpackIgnore: true */ "@ffmpeg/" + "ffmpeg");
    const utilMod = await import(/* webpackIgnore: true */ "@ffmpeg/" + "util");
    const { FFmpeg } = ffmpegMod as typeof import("@ffmpeg/ffmpeg");
    const { fetchFile, toBlobURL } = utilMod as typeof import("@ffmpeg/util");
    const ffmpeg = new FFmpeg();
    const base = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd";
    await ffmpeg.load({
      coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
      wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm"),
    });
    onProgress?.({ ratio: 0.18, detail: "Extracting audio" });
    const input = file.name.replace(/[^\w.-]+/g, "_") || "input.bin";
    await ffmpeg.writeFile(input, await fetchFile(file));
    const code = await ffmpeg.exec(["-i", input, "-ac", "1", "-ar", "16000", "-f", "f32le", "out.pcm"]);
    if (code !== 0) return null;
    const raw = await ffmpeg.readFile("out.pcm");
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array();
    if (bytes.byteLength < 4) return null;
    return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
  } catch {
    return null;
  }
}

async function extractWithMediabunny(file: File, onProgress?: ProgressFn): Promise<Float32Array | null> {
  try {
    const mb = await import("mediabunny");
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    const can = await track.canDecode();
    if (!can) return null;
    onProgress?.({ ratio: 0.2, detail: "Extracting audio" });
    const sink = new mb.AudioBufferSink(track);
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx();
    const parts: Float32Array[] = [];
    let total = 0;
    try {
      for await (const wrap of sink.buffers(0)) {
        const audio = wrap.buffer;
        const sr = audio.sampleRate;
        const ch = audio.numberOfChannels;
        const outLen = Math.max(1, Math.round((audio.length * 16000) / sr));
        const out = new Float32Array(outLen);
        const channels: Float32Array[] = [];
        for (let c = 0; c < ch; c++) channels.push(audio.getChannelData(c));
        for (let i = 0; i < outLen; i++) {
          const src = Math.min(audio.length - 1, Math.floor((i * sr) / 16000));
          let sum = 0;
          for (let c = 0; c < ch; c++) sum += channels[c][src];
          out[i] = sum / ch;
        }
        parts.push(out);
        total += out.length;
      }
    } finally {
      await ctx.close().catch(() => undefined);
    }
    if (!total) return null;
    const merged = new Float32Array(total);
    let cursor = 0;
    for (const part of parts) {
      merged.set(part, cursor);
      cursor += part.length;
    }
    return merged;
  } catch {
    return null;
  }
}

async function fileTo16k(file: File, onProgress?: ProgressFn): Promise<Float32Array> {
  onProgress?.({ ratio: 0.05, detail: "Reading the file" });
  const decoded = await decodeToPcm(file);
  if (decoded && decoded.length > 1600) return decoded;
  const extracted = await extractWithFfmpeg(file, onProgress);
  if (extracted && extracted.length > 1600) return extracted;
  const bun = await extractWithMediabunny(file, onProgress);
  if (bun && bun.length > 1600) return bun;
  if (decoded && decoded.length) return decoded;
  if (extracted && extracted.length) return extracted;
  if (bun && bun.length) return bun;
  throw new Error("This file has no audio the browser can read.");
}

export async function transcribeFile(file: File, onProgress?: ProgressFn): Promise<TranscriptLine[]> {
  const audio = await fileTo16k(file, onProgress);
  return transcribePcm(audio, onProgress);
}
