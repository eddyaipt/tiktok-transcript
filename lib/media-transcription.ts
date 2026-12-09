/**
 * On-device speech transcription. The browser loads @xenova/transformers
 * (Whisper tiny.en, ONNX) after the visitor starts a job, decodes the
 * chosen audio or video file, and returns timestamped lines.
 * No file is uploaded on this path.
 */

export type TranscriptLine = {
  start: number;
  end: number;
  text: string;
};

export type TranscriptProgress = {
  stage: "load" | "decode" | "transcribe";
  ratio: number;
  detail: string;
};

type Transcriber = (audio: Float32Array, options: Record<string, unknown>) => Promise<{
  text?: string;
  chunks?: { text?: string; timestamp?: [number, number | null] }[];
}>;

let cached: Promise<Transcriber> | null = null;

function loadTranscriber(onProgress?: (ratio: number) => void): Promise<Transcriber> {
  if (cached) return cached;
  cached = (async () => {
    const mod = await import("@xenova/transformers");
    const env = mod.env;
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    const pipe = await mod.pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", {
      progress_callback: (p: { status?: string; progress?: number }) => {
        if (typeof p?.progress === "number" && onProgress) onProgress(Math.min(1, p.progress / 100));
      },
    });
    return pipe as unknown as Transcriber;
  })();
  cached.catch(() => {
    cached = null;
  });
  return cached;
}

async function decodeToMono16k(file: File, onStage: (detail: string) => void): Promise<Float32Array> {
  onStage("Reading the file");
  const buf = await file.arrayBuffer();
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(buf.slice(0));
    const rate = 16000;
    const length = Math.max(1, Math.ceil(audio.duration * rate));
    const offline = new OfflineAudioContext(1, length, rate);
    const source = offline.createBufferSource();
    source.buffer = audio;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/** Transcribe a visitor's audio or video file into timestamped lines. */
export async function transcribeFile(
  file: File,
  onProgress?: (p: TranscriptProgress) => void,
): Promise<TranscriptLine[]> {
  const report = (stage: TranscriptProgress["stage"], ratio: number, detail: string) => {
    onProgress?.({ stage, ratio, detail });
  };
  report("load", 0.02, "Loading the speech model");
  const transcriber = await loadTranscriber((ratio) => report("load", 0.02 + ratio * 0.35, "Loading the speech model"));
  report("decode", 0.4, "Reading the audio");
  const samples = await decodeToMono16k(file, (detail) => report("decode", 0.45, detail));
  if (!samples.length) throw new Error("empty_audio");
  report("transcribe", 0.55, "Writing the spoken words");
  const out = await transcriber(samples, {
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
  });
  const lines: TranscriptLine[] = [];
  const chunks = out.chunks ?? [];
  for (const chunk of chunks) {
    const text = (chunk.text ?? "").replace(/\s+/g, " ").trim();
    const ts = chunk.timestamp;
    if (!text || !ts) continue;
    const start = Number(ts[0] ?? 0);
    const end = ts[1] == null ? start + 2 : Number(ts[1]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    lines.push({ start: Math.max(0, start), end: Math.max(start + 0.2, end), text });
  }
  if (!lines.length && (out.text ?? "").trim()) {
    lines.push({ start: 0, end: Math.max(1, samples.length / 16000), text: out.text!.replace(/\s+/g, " ").trim() });
  }
  report("transcribe", 1, "Done");
  return lines;
}

export function pad(n: number, w: number): string {
  let s = String(Math.floor(Math.abs(n)));
  while (s.length < w) s = "0" + s;
  return s;
}

export function stamp(sec: number, comma: boolean): string {
  const safe = Math.max(0, sec);
  let ms = Math.round(safe * 1000);
  const h = Math.floor(ms / 3600000);
  ms %= 3600000;
  const m = Math.floor(ms / 60000);
  ms %= 60000;
  const s = Math.floor(ms / 1000);
  ms %= 1000;
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${comma ? "," : "."}${pad(ms, 3)}`;
}

export function formatBody(lines: TranscriptLine[], fmt: "txt" | "srt" | "vtt"): string {
  if (fmt === "txt") return lines.map((ln) => `${stamp(ln.start, false)}\t${ln.text}`).join("\n") + "\n";
  if (fmt === "vtt") {
    const body = lines
      .map((ln, i) => `${i + 1}\n${stamp(ln.start, false)} --> ${stamp(ln.end, false)}\n${ln.text}`)
      .join("\n\n");
    return `WEBVTT\n\n${body}\n`;
  }
  return lines.map((ln, i) => `${i + 1}\n${stamp(ln.start, true)} --> ${stamp(ln.end, true)}\n${ln.text}`).join("\n\n") + "\n";
}

export function isTikTokUrl(value: string): boolean {
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    return false;
  }
  const h = u.hostname.replace(/^www\./, "");
  if (h !== "tiktok.com" && h !== "vm.tiktok.com" && h !== "vt.tiktok.com") return false;
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  return /\/video\/\d+/.test(u.pathname) || h === "vm.tiktok.com" || h === "vt.tiktok.com" || /^\/t\/[\w-]+/.test(u.pathname);
}
