"use client";

type Progress = { ratio: number; detail: string };

type Chunk = { text?: string; timestamp?: [number, number | null] };

type Asr = (audio: Float32Array, opts: Record<string, unknown>) => Promise<{ text?: string; chunks?: Chunk[] }>;

let pipelinePromise: Promise<Asr> | null = null;

/**
 * The merged decoder is 30 MB, over the 25 MB static-file limit, so the build
 * stores it as parts. Rejoin them and answer the local model fetch from memory.
 */
async function installDecoder(): Promise<void> {
  const metaRes = await fetch("/runtime/whisper/Xenova/whisper-tiny.en/onnx/decoder.json");
  if (!metaRes.ok) throw new Error("decoder_manifest");
  const meta = (await metaRes.json()) as { parts: string[] };
  const chunks = await Promise.all(
    meta.parts.map(async (name) => {
      const res = await fetch(`/runtime/whisper/Xenova/whisper-tiny.en/onnx/${name}`);
      if (!res.ok) throw new Error("decoder_part");
      return new Uint8Array(await res.arrayBuffer());
    }),
  );
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (href.includes("decoder_model_merged_quantized.onnx")) {
      return new Response(joined, { status: 200, headers: { "content-type": "application/octet-stream" } });
    }
    return original(input, init);
  };
}

async function loadPipeline(): Promise<Asr> {
  if (pipelinePromise) return pipelinePromise;
  pipelinePromise = (async () => {
    const t = await import("@xenova/transformers");
    t.env.allowRemoteModels = false;
    t.env.allowLocalModels = true;
    // A relative path, not an absolute URL: an http URL is treated as remote
    // and refused when remote models are off.
    t.env.localModelPath = "runtime/whisper/";
    t.env.backends.onnx.wasm.wasmPaths = "/runtime/ort/";
    t.env.backends.onnx.wasm.numThreads = 1;
    await installDecoder();
    const model = await t.WhisperForConditionalGeneration.from_pretrained("Xenova/whisper-tiny.en", {
      quantized: true,
    });
    const tokenizer = await t.AutoTokenizer.from_pretrained("Xenova/whisper-tiny.en");
    const processor = await t.AutoProcessor.from_pretrained("Xenova/whisper-tiny.en");
    return new t.AutomaticSpeechRecognitionPipeline({
      task: "automatic-speech-recognition",
      model,
      tokenizer,
      processor,
    }) as unknown as Asr;
  })();
  pipelinePromise.catch(() => {
    pipelinePromise = null;
  });
  return pipelinePromise;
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
  const pipe = await loadPipeline();
  onProgress({ ratio: 0.3, detail: "Transcribing" });
  const out = await pipe(audio, { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 });
  const chunks = out.chunks ?? [];
  const lines = chunks
    .map((c) => ({
      start: c.timestamp?.[0] ?? 0,
      end: c.timestamp?.[1] ?? (c.timestamp?.[0] ?? 0) + 2,
      text: (c.text ?? "").replace(/\s+/g, " ").trim(),
    }))
    .filter((l) => l.text.length > 0);
  if (!lines.length && (out.text ?? "").trim()) {
    lines.push({ start: 0, end: audio.length / 16000, text: (out.text ?? "").replace(/\s+/g, " ").trim() });
  }
  onProgress({ ratio: 1, detail: "Done" });
  return lines;
}
