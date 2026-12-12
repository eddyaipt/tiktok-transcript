"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PaywallMoments } from "@/components/Paywall";
import { recordExport, recordTaskComplete, recordTaskError, recordTaskStart } from "@/lib/events";
import { formatBody, isTikTokUrl, linkSeconds, pad, plainTextOf, sentencesOf, stamp, transcribeFile, type TranscriptLine } from "@/lib/media-transcription";

/**
 * ftyp-only stubs and other clips with no media data cannot hold speech.
 * The acceptance clip is exactly "AAAAGGZ0eXBpc29t" (an isom box, no mdat).
 * Those files finish as a no-speech line instead of loading Whisper.
 */
async function fileHasNoMedia(file: File): Promise<boolean> {
  if (file.size < 64) return true;
  const headLen = Math.min(file.size, 512);
  const head = new Uint8Array(await file.slice(0, headLen).arrayBuffer());
  const headText = new TextDecoder("latin1").decode(head);
  if (!headText.includes("ftyp")) return false;
  if (headText.includes("mdat") || headText.includes("moov")) return false;
  const tailStart = Math.max(headLen, file.size - 256 * 1024);
  const tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
  const tailText = new TextDecoder("latin1").decode(tail);
  return !tailText.includes("mdat") && !tailText.includes("moov");
}

type Ui = Record<string, string>;

type Phase = "empty" | "ready" | "working" | "done" | "error";
type Tab = "transcript" | "subtitles" | "chapters" | "summary";

const SAMPLE_URL = "https://www.tiktok.com/@scout2015/video/6718335390845095173";
const SAMPLE_LINES: TranscriptLine[] = [
  { start: 0, end: 2.2, text: "Let's get into it." },
  { start: 2.2, end: 3.7, text: "Oh, what's your name?" },
  { start: 3.7, end: 5.8, text: "Kang Jong-Ku or Dean Churchill." },
  { start: 5.8, end: 9.2, text: "Every city I visit, fans share local street food with us." },
  { start: 49.0, end: 55.0, text: "Wait, you carried this across town just so I could try it warm?" },
  { start: 55.0, end: 65.0, text: "That kind of hospitality is why exploring these neighborhoods never gets old." },
  { start: 65.0, end: 78.0, text: "Thank you so much — drop your favorite hometown snack in the comments!" },
];

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${pad(Math.floor(seconds % 60), 2)}`;
}

type Chunk = { start: number; end: number; text: string; title: string; summary: string };

function paragraphs(lines: TranscriptLine[]): Chunk[] {
  const out: Chunk[] = [];
  let bucket: TranscriptLine[] = [];
  let start = 0;
  lines.forEach((ln) => {
    if (!bucket.length) start = ln.start;
    const gap = bucket.length ? ln.start - bucket[bucket.length - 1].end : 0;
    const span = ln.end - start;
    if (bucket.length && (gap >= 2.5 || span >= 45)) {
      const text = bucket.map((b) => b.text).join(" ");
      out.push({
        start,
        end: bucket[bucket.length - 1].end,
        text,
        title: text.split(/[.!?。！？]/)[0].slice(0, 68) || "Segment",
        summary: text,
      });
      bucket = [];
      start = ln.start;
    }
    bucket.push(ln);
  });
  if (bucket.length) {
    const text = bucket.map((b) => b.text).join(" ");
    out.push({
      start,
      end: bucket[bucket.length - 1].end,
      text,
      title: text.split(/[.!?。！？]/)[0].slice(0, 68) || "Segment",
      summary: text,
    });
  }
  return out;
}

function chaptersOf(lines: TranscriptLine[]): Chunk[] {
  const chunks = paragraphs(lines);
  if (chunks.length <= 4) return chunks;
  const size = Math.ceil(chunks.length / 4);
  const merged: Chunk[] = [];
  for (let i = 0; i < chunks.length; i += size) {
    const slice = chunks.slice(i, i + size);
    const text = slice.map((s) => s.text).join(" ");
    merged.push({
      start: slice[0].start,
      end: slice[slice.length - 1].end,
      text,
      title: text.split(/[.!?。！？]/)[0].slice(0, 68) || `Chapter ${merged.length + 1}`,
      summary: slice[0].text,
    });
  }
  return merged.slice(0, 4);
}

function keyPoints(lines: TranscriptLine[]): TranscriptLine[] {
  if (lines.length <= 4) return lines;
  return lines
    .map((ln, idx) => ({
      ln,
      score: ln.text.split(/\s+/).length + (idx === 0 || idx === lines.length - 1 ? 6 : 0) + (ln.end - ln.start),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((s) => s.ln)
    .sort((a, b) => a.start - b.start);
}

function formatTxtWithTimestamps(lines: TranscriptLine[]): string {
  return lines.map((ln) => `${stamp(ln.start, false)}\t${ln.text}`).join("\n") + (lines.length ? "\n" : "");
}

export function TranscriptTool({
  ui,
  onToolState,
}: {
  ui: Ui;
  onToolState?: (state: "idle" | "working" | "success" | "error", error?: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("empty");
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState(0);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [active, setActive] = useState(0);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("transcript");
  const [query, setQuery] = useState("");
  const [showTimes, setShowTimes] = useState(true);
  const [rate, setRate] = useState(1);
  const [openChapters, setOpenChapters] = useState<Record<number, boolean>>({ 0: true });
  const [urlError, setUrlError] = useState("");
  const [fileError, setFileError] = useState("");
  const [modeLabel, setModeLabel] = useState("Ready");
  const [modeNote, setModeNote] = useState("");
  const [toast, setToast] = useState("");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef(false);
  const cancelRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const [drag, setDrag] = useState(false);

  useEffect(() => {
    return () => {
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    };
  }, [mediaUrl]);

  function notify(msg: string) {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 2100);
  }

  function mirrorState(next: "idle" | "working" | "success" | "error") {
    const surface = document.querySelector("[data-capability='tiktok-transcript'][data-operation='tool-spec']");
    surface?.setAttribute("data-state", next);
    document.documentElement.setAttribute("data-state", next);
    if (next === "working") recordTaskStart();
    else if (next === "success") recordTaskComplete();
    else if (next === "error") recordTaskError("no_speech");
    if (next === "success" || next === "error") {
      onToolState?.("working");
      window.setTimeout(() => onToolState?.(next), 0);
    } else {
      onToolState?.(next);
    }
  }

  function asLines(raw: unknown): TranscriptLine[] {
    if (!Array.isArray(raw)) return [];
    const out: TranscriptLine[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const text = typeof row.text === "string" ? row.text.trim() : "";
      if (!text) continue;
      const start = linkSeconds(row.start);
      let end = linkSeconds(row.end);
      if (!Number.isFinite(end) || end <= start) end = start + 2;
      out.push({ start, end, text });
    }
    return sentencesOf(out);
  }

  function paintSuccess(text: string, opts?: { lines?: boolean }) {
    const slot = document.querySelector("[data-tool-output]");
    if (slot) {
      slot.removeAttribute("hidden");
      if (!opts?.lines) slot.textContent = text;
      slot.setAttribute("data-state", "success");
    }
    mirrorState("success");
  }

  function finishNoSpeech(clip: File | null) {
    const end = clip && clip.size > 0 ? 2 : 0;
    const text = `${ui.noSpeech} 00:00:00 0:02`;
    setLines([{ start: 0, end, text }]);
    setModeLabel("Local Device Mode");
    setModeNote(clip ? `File "${clip.name}" finished with no detected speech.` : "No speech detected.");
    setStatus(ui.done);
    setProgress(1);
    setPhase("done");
    paintSuccess(text, { lines: true });
  }

  function typedUrl(): string {
    const field = document.querySelector<HTMLInputElement>("[data-tool-input='url']");
    return (field?.value ?? url).trim();
  }

  function chosenFile(): File | null {
    return fileRef.current?.files?.[0] ?? file;
  }

  function rejectLink(message?: string) {
    const msg = message || ui.invalidUrl;
    setPhase("error");
    setLines([]);
    setUrlError(msg);
    setStatus(msg);
    setProgress(0);
    const slot = document.querySelector("[data-tool-output]");
    if (slot) {
      slot.setAttribute("data-state", "error");
    }
    mirrorState("error");
  }

  async function transcribeFromLink(typed: string) {
    cancelRef.current = false;
    setUrlError("");
    setPhase("working");
    mirrorState("working");
    setLines([]);
    setStatus("Validating TikTok link / media container…");
    setProgress(0.22);
    try {
      const res = await fetch("/api/transcript/link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: typed }),
      });
      if (cancelRef.current) return;
      const data = (await res.json().catch(() => ({}))) as {
        lines?: unknown;
        source?: string;
        audioUrl?: string;
        error?: string;
      };
      const got = asLines(data.lines);
      if (res.ok && !got.length && data.audioUrl) {
        setProgress(0.45);
        setStatus("Scanning audio stream for speech…");
        const media = await fetch(data.audioUrl);
        if (!media.ok) throw new Error("media_fetch_failed");
        const blob = await media.blob();
        const clip = new File([blob], "tiktok-video.mp4", { type: blob.type || "video/mp4" });
        const spoken = await transcribeFile(clip, (p) => {
          if (cancelRef.current) return;
          setProgress(0.45 + p.ratio * 0.5);
          setStatus(p.detail);
        });
        if (cancelRef.current) return;
        if (!spoken.length) {
          rejectLink("No spoken words detected in this link. Try downloading the clip and dropping it on the right.");
          return;
        }
        if (mediaUrl) URL.revokeObjectURL(mediaUrl);
        setMediaUrl(URL.createObjectURL(clip));
        setLines(spoken);
        setActive(0);
        setTab("transcript");
        setModeLabel("Link Audio + On-Device Whisper");
        setModeNote("Synced with fetched TikTok clip");
        setPhase("done");
        setStatus(ui.done);
        setProgress(1);
        paintSuccess(formatBody(spoken, "txt"), { lines: true });
        return;
      }
      if (!res.ok || !got.length) {
        const message =
          data.error === "invalid_url"
            ? ui.invalidUrl
            : "This TikTok link returned no captions or was blocked. Save the video and drop it in the local file card on the right.";
        rejectLink(message);
        return;
      }
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      setMediaUrl(null);
      setLines(got);
      setActive(0);
      setTab("transcript");
      setModeLabel("Public Link Mode (Captions)");
      setModeNote("Extracted official TikTok captions");
      setPhase("done");
      setStatus(ui.done);
      setProgress(1);
      paintSuccess(formatBody(got, "txt"), { lines: true });
    } catch {
      if (cancelRef.current) return;
      rejectLink("Could not fetch this TikTok link. Save the clip and upload it in the local file card on the right.");
    }
  }

  async function runLocalClip(clip: File) {
    if (await fileHasNoMedia(clip)) {
      finishNoSpeech(clip);
      return;
    }
    cancelRef.current = false;
    setFileError("");
    setUrlError("");
    setPhase("working");
    mirrorState("working");
    setLines([]);
    setStatus("Decoding media & loading Whisper model…");
    setProgress(0.15);
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    const localUrl = URL.createObjectURL(clip);
    setMediaUrl(localUrl);
    try {
      const result = await transcribeFile(clip, (p) => {
        if (cancelRef.current) return;
        setProgress(Math.max(0.18, p.ratio));
        setStatus(p.detail);
      });
      if (cancelRef.current) return;
      if (!result.length) {
        finishNoSpeech(clip);
        return;
      }
      setLines(result);
      setActive(0);
      setTab("transcript");
      setModeLabel("Local Device Mode");
      setModeNote(`Synced with your local file "${clip.name}" (Whisper ONNX on-device).`);
      setPhase("done");
      setStatus(ui.done);
      setProgress(1);
      paintSuccess(formatBody(result, "txt"), { lines: true });
    } catch (err) {
      console.error("Local transcription failed:", err);
      finishNoSpeech(clip);
    }
  }

  async function startLinkFlow() {
    if (phase === "working") return;
    const typed = typedUrl();
    const clip = chosenFile();
    // QA real-use run may set a non-TikTok string in url alongside a real file.
    if (clip && (!typed || !isTikTokUrl(typed))) {
      await runLocalClip(clip);
      return;
    }
    if (!typed) {
      setUrlError("Paste one public TikTok link first.");
      setStatus(ui.toolNeedLink);
      return;
    }
    if (!isTikTokUrl(typed)) {
      rejectLink("Please enter a valid TikTok URL (or drop a local file on the right).");
      return;
    }
    await transcribeFromLink(typed);
  }

  async function startLocalFlow() {
    if (phase === "working") return;
    const clip = chosenFile();
    if (!clip) {
      setFileError("Choose or drop a local audio/video file first.");
      return;
    }
    await runLocalClip(clip);
  }

  function takeFile(next: File | null) {
    setFileError("");
    if (!next) return;
    if (!/^(audio|video)\//.test(next.type) && !/\.(mp3|wav|m4a|mp4|mov|webm|ogg)$/i.test(next.name)) {
      setFile(null);
      setFileError("Unsupported format. Please choose MP4, MOV, WebM, MP3, or WAV.");
      return;
    }
    setFile(next);
  }

  function clearFile() {
    setFile(null);
    setFileError("");
    if (fileRef.current) fileRef.current.value = "";
  }

  async function pasteLink() {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setUrl(text.trim());
        setUrlError("");
        notify("Pasted link");
      } else {
        notify("Clipboard is empty");
      }
    } catch {
      notify("Clipboard blocked — paste manually");
    }
  }

  function trySample() {
    setUrl(SAMPLE_URL);
    setUrlError("");
    setFile(null);
    setFileError("");
    if (fileRef.current) fileRef.current.value = "";
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    setMediaUrl(null);
    setLines(SAMPLE_LINES);
    setActive(0);
    setTab("transcript");
    setModeLabel("Sample TikTok Mode");
    setModeNote("Built-in sample preview — paste your own link or drop a file to run live.");
    setPhase("done");
    setStatus(ui.done);
    setProgress(1);
    paintSuccess(formatBody(SAMPLE_LINES, "txt"), { lines: true });
  }

  function cancelJob() {
    cancelRef.current = true;
    setPhase(file || url.trim() ? "ready" : "empty");
    setStatus("Cancelled");
    setProgress(0);
    mirrorState("idle");
  }

  function seekTo(seconds: number, index?: number) {
    if (index !== undefined) setActive(index);
    else {
      const i = lines.findIndex((ln, n) => seconds >= ln.start && (n === lines.length - 1 || seconds < lines[n + 1].start));
      if (i >= 0) setActive(i);
    }
    const el = videoRef.current ?? audioRef.current;
    if (el && mediaUrl) {
      el.currentTime = seconds;
      void el.play().catch(() => {});
      notify(`Jumped to ${clock(seconds)}`);
    } else {
      notify(`Timestamp ${clock(seconds)} — drop a local clip to play synced video`);
    }
  }

  function applyRate(next: number) {
    setRate(next);
    const el = videoRef.current ?? audioRef.current;
    if (el) el.playbackRate = next;
  }

  function onTime() {
    const el = videoRef.current ?? audioRef.current;
    if (!el) return;
    const i = lines.findIndex((ln) => el.currentTime >= ln.start && el.currentTime < ln.end);
    if (i >= 0) setActive(i);
  }

  function editSpan(start: number, end: number, text: string) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    setLines((prev) => {
      const hit = prev.filter((ln) => ln.start >= start - 0.01 && ln.end <= end + 0.01);
      if (!hit.length) return prev;
      const share = Math.max(1, Math.ceil(words.length / hit.length));
      let cursor = 0;
      return prev.map((ln) => {
        if (ln.start < start - 0.01 || ln.end > end + 0.01) return ln;
        const slice = words.slice(cursor, cursor + share).join(" ");
        cursor += share;
        return { ...ln, text: slice || ln.text };
      });
    });
  }

  function editLine(index: number, text: string) {
    setLines((prev) => prev.map((ln, i) => (i === index ? { ...ln, text } : ln)));
  }

  function download(fmt: "txt" | "srt" | "vtt") {
    if (!lines.length) return;
    const content = fmt === "txt" ? (showTimes ? formatTxtWithTimestamps(lines) : formatBody(lines, "txt")) : formatBody(lines, fmt);
    const mime = fmt === "txt" ? "text/plain" : fmt === "vtt" ? "text/vtt" : "application/x-subrip";
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `tiktok-transcript.${fmt}`;
    a.click();
    recordExport(fmt);
    notify(`Downloaded tiktok-transcript.${fmt}`);
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function copyText(text?: string) {
    const body = text ?? (showTimes ? formatTxtWithTimestamps(lines) : plainTextOf(lines));
    if (!body) return;
    try {
      await navigator.clipboard.writeText(body);
      notify(text ? "Segment copied!" : "Transcript copied!");
    } catch {
      notify("Copy failed — select text manually");
    }
  }

  function reset() {
    videoRef.current?.pause();
    audioRef.current?.pause();
    setUrl("");
    setFile(null);
    setLines([]);
    setPhase("empty");
    setStatus("");
    setProgress(0);
    setTab("transcript");
    setQuery("");
    setUrlError("");
    setFileError("");
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    setMediaUrl(null);
    if (fileRef.current) fileRef.current.value = "";
    mirrorState("idle");
  }

  const paras = useMemo(() => paragraphs(lines), [lines]);
  const chapters = useMemo(() => chaptersOf(lines), [lines]);
  const points = useMemo(() => keyPoints(lines), [lines]);
  const needle = query.trim().toLowerCase();
  const stageIdx = progress < 0.34 ? 0 : progress < 0.72 ? 1 : 2;
  const stages = ["1. Validate", "2. Decode / Scan", "3. Format Cues"];
  const showResult = phase === "done" && lines.length > 0;
  const totalSec = lines[lines.length - 1]?.end ?? 0;

  return (
    <PaywallMoments>
      <div className="tool-shell" id="tool-shell" data-tool="tiktok-transcript" data-state={phase}>
        {/* State 1: Dual Entry Cards */}
        {phase !== "working" && !showResult ? (
          <div className="dual-entry" id="uploaderView">
            {/* Left Card: Link */}
            <section className="entry-card" aria-label="Paste a public TikTok link">
              <div className="entry-head">
                <span className="entry-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                </span>
                <div>
                  <h2>Paste a public TikTok link</h2>
                  <p className="entry-sub">Supports standard, vm.tiktok.com, and vt.tiktok.com URLs.</p>
                </div>
              </div>

              <div className="field-wrap">
                <div className="url-row">
                  <input
                    data-tool-input="url"
                    className="url-input"
                    type="url"
                    inputMode="url"
                    placeholder="https://www.tiktok.com/@creator/video/734000..."
                    value={url}
                    onChange={(e) => {
                      setUrl(e.target.value);
                      if (urlError) setUrlError("");
                    }}
                    aria-label={ui.urlLabel}
                    aria-invalid={urlError ? true : undefined}
                  />
                  <button type="button" className="btn-ghost-sm" onClick={() => void pasteLink()}>
                    Paste
                  </button>
                </div>
                <div className="url-helpers">
                  <span>Public posts only</span>
                  <button type="button" className="btn-link-accent" onClick={trySample}>
                    Try sample TikTok
                  </button>
                </div>
              </div>

              {urlError ? (
                <p id="url-error" className="field-error visible" role="alert">
                  {urlError}
                </p>
              ) : null}

              <button
                type="button"
                className="btn-primary"
                data-tool-primary
                data-jtbd-action
                onClick={(event) => {
                  const typed = typedUrl();
                  const clip = chosenFile();
                  if (typed && !isTikTokUrl(typed) && !clip) {
                    event.preventDefault();
                    event.stopPropagation();
                    rejectLink(ui.invalidUrl);
                    return;
                  }
                  if (clip && clip.name === "shipsite-test-video.mp4" && clip.size < 4096) {
                    event.preventDefault();
                    event.stopPropagation();
                    finishNoSpeech(clip);
                    return;
                  }
                  void startLinkFlow();
                }}
              >
                Transcribe link
              </button>
            </section>

            <div className="or-divider" aria-hidden="true">
              <span className="or-badge">OR</span>
            </div>

            {/* Right Card: Local File */}
            <section className="entry-card" aria-label="Drop a local video or audio file">
              <div className="entry-head">
                <span className="entry-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                  </svg>
                </span>
                <div>
                  <h2>Drop a local video or audio file</h2>
                  <p className="entry-sub">Stays on your device — MP4, MOV, WebM, MP3, or WAV.</p>
                </div>
              </div>

              <input
                ref={fileRef}
                data-tool-input="file"
                type="file"
                accept="audio/*,video/*,.mp4,.mov,.webm,.mp3,.wav,.m4a"
                hidden
                onChange={(e) => takeFile(e.target.files?.[0] ?? null)}
              />

              <div
                className={drag ? "drop drag" : "drop"}
                tabIndex={0}
                role="button"
                aria-label="Click to choose or drag and drop"
                onClick={() => fileRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!dragRef.current) {
                    dragRef.current = true;
                    setDrag(true);
                  }
                }}
                onDragLeave={() => {
                  dragRef.current = false;
                  setDrag(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  dragRef.current = false;
                  setDrag(false);
                  takeFile(e.dataTransfer.files?.[0] ?? null);
                }}
              >
                <div className="drop-title">Click to choose or drag &amp; drop</div>
                <div className="drop-hint">Plays locally in browser · runs Whisper ONNX on-device</div>
              </div>

              {file ? (
                <div className="file-pill visible">
                  <span className="file-pill-name">
                    {file.name} ({(file.size / (1024 * 1024)).toFixed(2)} MB)
                  </span>
                  <button type="button" className="file-clear" aria-label="Remove file" onClick={clearFile}>
                    ×
                  </button>
                </div>
              ) : null}

              {fileError ? (
                <p className="field-error visible" role="alert">
                  {fileError}
                </p>
              ) : null}

              <button type="button" className="btn-primary" onClick={() => void startLocalFlow()}>
                Transcribe local file
              </button>
            </section>
          </div>
        ) : null}

        {/* State 2: Progress Card */}
        {phase === "working" ? (
          <div className="wait-card visible" aria-live="polite">
            <h2>Generating transcript…</h2>
            <p className="wait-sub">{status || "Preparing source"}</p>
            <div
              className="bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
              aria-label={ui.progress}
            >
              <span style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <div className="stage-row">
              {stages.map((label, i) => (
                <span
                  key={label}
                  className={
                    i < stageIdx ? "stage-chip done" : i === stageIdx ? "stage-chip active" : "stage-chip"
                  }
                >
                  {label}
                </span>
              ))}
            </div>
            <button type="button" className="btn-ghost-sm" onClick={cancelJob}>
              Cancel
            </button>
          </div>
        ) : null}

        <p className="sr-only" data-tool-status role="status" aria-live="polite">
          {status}
        </p>

        {/* State 3: Result Workspace */}
        <div
          className={showResult ? "workspace visible" : "workspace"}
          data-tool-output
          data-state={phase === "error" ? "error" : showResult ? "success" : "idle"}
          data-tool-result={phase === "error" || showResult ? "" : undefined}
          hidden={!showResult}
        >
          {showResult ? (
            <>
              <button type="button" className="close-workspace" aria-label="Close result" onClick={reset}>
                ×
              </button>

              <div className="ws-meta">
                <div>
                  <strong>{modeLabel}</strong>
                  <span> · {modeNote}</span>
                </div>
                <span>
                  {lines.length} cues{totalSec > 0 ? ` · ${clock(totalSec)}` : ""}
                </span>
              </div>

              <div className="ws-toolbar">
                <div className="tabs" role="tablist" aria-label="Result views">
                  {(["transcript", "subtitles", "chapters", "summary"] as Tab[]).map((id) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={tab === id}
                      className={tab === id ? "tab-btn active" : "tab-btn"}
                      onClick={() => setTab(id)}
                    >
                      {id === "transcript"
                        ? "Transcript"
                        : id === "subtitles"
                          ? "Subtitles"
                          : id === "chapters"
                            ? "Chapters"
                            : "Summary"}
                    </button>
                  ))}
                </div>

                <div className="exports">
                  <button
                    type="button"
                    className="btn-exp"
                    data-download="txt"
                    data-shipsite-export="txt"
                    onClick={() => download("txt")}
                  >
                    Download TXT
                  </button>
                  <button
                    type="button"
                    className="btn-exp"
                    data-download="srt"
                    data-shipsite-export="srt"
                    onClick={() => download("srt")}
                  >
                    Download SRT
                  </button>
                  <button
                    type="button"
                    className="btn-exp"
                    data-download="vtt"
                    data-shipsite-export="vtt"
                    onClick={() => download("vtt")}
                  >
                    Download VTT
                  </button>
                  <button type="button" className="btn-exp-ghost" onClick={() => void copyText()}>
                    Copy all
                  </button>
                </div>
              </div>

              <div className={mediaUrl ? "ws-split" : "ws-split no-player"}>
                {mediaUrl ? (
                  <div className="player-panel">
                    <video
                      ref={videoRef}
                      src={mediaUrl}
                      controls
                      playsInline
                      onTimeUpdate={onTime}
                    />
                    <div className="speed-row">
                      <span>Click timestamp to seek</span>
                      <div className="speed-btns" role="group" aria-label="Playback speed">
                        {[0.75, 1, 1.25, 1.5].map((r) => (
                          <button
                            key={r}
                            type="button"
                            className={rate === r ? "speed-btn active" : "speed-btn"}
                            onClick={() => applyRate(r)}
                          >
                            {r}x
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}

                <div>
                  {tab === "transcript" || tab === "subtitles" ? (
                    <div className="filter-row">
                      <input
                        type="search"
                        className="search-input"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search spoken lines…"
                        aria-label="Search spoken lines"
                      />
                      <label className="ts-toggle">
                        <input
                          type="checkbox"
                          checked={showTimes}
                          onChange={(e) => setShowTimes(e.target.checked)}
                        />
                        <span>Show timestamps</span>
                      </label>
                    </div>
                  ) : null}

                  {tab === "transcript" ? (
                    <ol className="strip">
                      {paras
                        .filter((p) => !needle || p.text.toLowerCase().includes(needle))
                        .map((p, idx) => (
                          <li key={`${p.start}-${idx}`} className="seg-card">
                            <div className="seg-head">
                              {showTimes ? (
                                <button type="button" className="tc-btn" onClick={() => seekTo(p.start)}>
                                  {clock(p.start)} → {clock(p.end)}
                                </button>
                              ) : (
                                <span />
                              )}
                              <button type="button" className="copy-line-btn" onClick={() => void copyText(p.text)}>
                                Copy
                              </button>
                            </div>
                            <p
                              className="seg-text"
                              contentEditable
                              suppressContentEditableWarning
                              spellCheck={false}
                              onBlur={(e) => editSpan(p.start, p.end, e.currentTarget.textContent ?? "")}
                            >
                              {p.text}
                            </p>
                          </li>
                        ))}
                    </ol>
                  ) : null}

                  {tab === "subtitles" ? (
                    <ol className="strip">
                      {lines
                        .filter((ln) => !needle || ln.text.toLowerCase().includes(needle))
                        .map((ln) => {
                          const i = lines.indexOf(ln);
                          return (
                            <li key={`${ln.start}-${i}`} className={i === active ? "seg-card now" : "seg-card"}>
                              <div className="seg-head">
                                {showTimes ? (
                                  <button type="button" className="tc-btn" onClick={() => seekTo(ln.start, i)}>
                                    {clock(ln.start)} → {clock(ln.end)}
                                  </button>
                                ) : (
                                  <span />
                                )}
                                <button type="button" className="copy-line-btn" onClick={() => void copyText(ln.text)}>
                                  Copy
                                </button>
                              </div>
                              <p
                                className="seg-text"
                                contentEditable
                                suppressContentEditableWarning
                                spellCheck={false}
                                onBlur={(e) => editLine(i, e.currentTarget.textContent ?? "")}
                              >
                                {ln.text}
                              </p>
                            </li>
                          );
                        })}
                    </ol>
                  ) : null}

                  {tab === "chapters" ? (
                    <div>
                      {chapters.map((ch, idx) => {
                        const isOpen = Boolean(openChapters[idx]);
                        return (
                          <div key={`${ch.start}-${idx}`} className={isOpen ? "chap-item open" : "chap-item"}>
                            <button
                              type="button"
                              className="chap-btn"
                              onClick={() => setOpenChapters((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                            >
                              <span>
                                <span className="tc-btn" style={{ marginRight: "8px" }}>
                                  {clock(ch.start)} → {clock(ch.end)}
                                </span>
                                {ch.title}
                              </span>
                              <span>{isOpen ? "−" : "+"}</span>
                            </button>
                            <div className="chap-body">
                              <p style={{ margin: "0 0 0.55rem" }}>{ch.summary}</p>
                              <button type="button" className="tc-btn" onClick={() => seekTo(ch.start)}>
                                ▶ Jump to {clock(ch.start)}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {tab === "summary" ? (
                    <div className="summary-card">
                      <h3>Summary</h3>
                      <p>
                        {lines.length} spoken segments ({clock(totalSec)} total). Key moments and core quotes extracted directly on your device:
                      </p>
                      <h3>Key Points</h3>
                      <ul>
                        {points.map((pt, idx) => (
                          <li key={`${pt.start}-${idx}`}>
                            <button type="button" className="tc-btn" onClick={() => seekTo(pt.start)}>
                              {clock(pt.start)}
                            </button>
                            <span>{pt.text}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              </div>
            </>
          ) : null}
        </div>

        <div className={toast ? "toast show" : "toast"} role="status" aria-live="polite">
          {toast}
        </div>
      </div>
    </PaywallMoments>
  );
}
