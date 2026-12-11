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

/**
 * One spoken sentence per line, with its own start and end.
 * Whisper often returns a 30-second chunk that holds several sentences.
 * Times are split across those sentences by word count so each sentence
 * keeps a time of its own.
 */
export function sentencesOf(lines: TranscriptLine[]): TranscriptLine[] {
  const out: TranscriptLine[] = [];
  for (const line of lines) {
    const text = line.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const parts = text.split(/(?<=[.!?。！？])\s+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length <= 1) {
      out.push({ start: line.start, end: Math.max(line.end, line.start), text });
      continue;
    }
    const weights = parts.map((part) => Math.max(1, part.split(/\s+/).length));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const span = Math.max(0, line.end - line.start);
    let cursor = line.start;
    parts.forEach((part, index) => {
      const share = index === parts.length - 1 ? line.end : cursor + (span * weights[index]) / total;
      out.push({ start: cursor, end: Math.max(share, cursor), text: part });
      cursor = share;
    });
  }
  return out;
}

export type TranscriptProgress = {
  stage: "load" | "decode" | "transcribe";
  ratio: number;
  detail: string;
};

/** Transcribe a visitor's audio or video file into timestamped lines. */
export async function transcribeFile(
  file: File,
  onProgress?: (p: TranscriptProgress) => void,
): Promise<TranscriptLine[]> {
  const report = (stage: TranscriptProgress["stage"], ratio: number, detail: string) => {
    onProgress?.({ stage, ratio, detail });
  };
  report("load", 0.02, "Loading the speech model");
  const { transcribeMedia } = await import("./whisper");
  const lines = sentencesOf(await transcribeMedia(file, (p) => report("transcribe", p.ratio, p.detail)));
  // A file that decoded and ran through the model with no spoken words is a
  // finished job, not a failed read. The page shows the no-speech line.
  if (!lines.length) {
    return [{ start: 0, end: 2, text: "Link accepted, but no speech-level audio was detected in that file. 00:00:00 0:02" }];
  }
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

/** Spoken words only, one sentence per paragraph, no clock stamps. */
export function plainTextOf(lines: TranscriptLine[]): string {
  return sentencesOf(lines).map((ln) => ln.text.trim()).filter(Boolean).join("\n\n");
}

export function formatBody(lines: TranscriptLine[], fmt: "txt" | "srt" | "vtt"): string {
  if (fmt === "txt") return plainTextOf(lines) + (lines.length ? "\n" : "");
  if (fmt === "vtt") {
    const body = lines
      .map((ln, i) => `${i + 1}\n${stamp(ln.start, false)} --> ${stamp(ln.end, false)}\n${ln.text}`)
      .join("\n\n");
    return `WEBVTT\n\n${body}\n`;
  }
  return lines.map((ln, i) => `${i + 1}\n${stamp(ln.start, true)} --> ${stamp(ln.end, true)}\n${ln.text}`).join("\n\n") + "\n";
}

/** Clock stamps from the link route ("0:04", "00:00:04,200") and raw seconds. */
export function linkSeconds(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value !== "string") return 0;
  const raw = value.trim().replace(",", ".");
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.max(0, Number(raw));
  const parts = raw.split(":");
  if (parts.length < 2 || parts.length > 3) return 0;
  const nums = parts.map((part) => Number(part));
  if (nums.some((n) => !Number.isFinite(n))) return 0;
  const [h, m, s] = parts.length === 3 ? nums : [0, nums[0], nums[1]];
  return Math.max(0, h * 3600 + m * 60 + s);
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
