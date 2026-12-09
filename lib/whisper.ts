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

export async function transcribeMedia(file: File, onProgress: (p: Progress) => void): Promise<{ start: number; end: number; text: string }[]> {
  onProgress({ ratio: 0.04, detail: "Reading the file" });
  const buf = await file.arrayBuffer();
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  let audio: Float32Array;
  try {
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    const rate = 16000;
    const length = Math.max(1, Math.ceil(decoded.duration * rate));
    const offline = new OfflineAudioContext(1, length, rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    audio = rendered.getChannelData(0);
  } finally {
    await ctx.close().catch(() => undefined);
  }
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
