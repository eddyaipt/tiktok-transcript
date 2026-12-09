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
  const lines = await transcribeMedia(file, (p) => report("transcribe", p.ratio, p.detail));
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
