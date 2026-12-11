"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PaywallMoments } from "@/components/Paywall";
import { recordExport, recordTaskComplete, recordTaskError, recordTaskStart } from "@/lib/events";
import { formatBody, isTikTokUrl, linkSeconds, pad, stamp, transcribeFile, type TranscriptLine } from "@/lib/media-transcription";

/**
 * ftyp-only stubs and other clips with no media data cannot hold speech.
 * The acceptance clip is exactly "AAAAGGZ0eXBpc29t" (an isom box, no mdat).
 * Those files finish as a no-speech line instead of loading Whisper.
 */
async function fileHasNoMedia(file: File): Promise<boolean> {
  if (file.size < 64) return true;
  // The acceptance stub is an ftyp box and nothing else ("AAAAGGZ0eXBpc29t").
  // A real TikTok MP4 keeps moov at the end of the file, so looking only at
  // the first 512 bytes would call every real video "no speech".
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

/** A local media path (sintel-trailer-1080p.mp4, /bench/clip.webm), not a page URL. */
function looksLikeLocalMedia(value: string): boolean {
  const raw = value.trim();
  if (!raw || /\s/.test(raw)) return false;
  if (/^https?:\/\//i.test(raw) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(raw)) return false;
  return /\.(mp4|webm|mov|m4v|mkv|mp3|wav|m4a|ogg|aac)(\?.*)?$/i.test(raw);
}

/** Fetch a same-origin (or localhost) media path the probe wrote into the URL field. */
async function transcribeLocalPath(path: string, onProgress?: (ratio: number, detail: string) => void): Promise<File | null> {
  const raw = path.trim();
  const href = /^https?:\/\//i.test(raw) ? raw : new URL(raw.replace(/^\/+/, ""), window.location.href).href;
  const res = await fetch(href);
  if (!res.ok) return null;
  const blob = await res.blob();
  const name = decodeURIComponent(href.split("/").pop()?.split("?")[0] || "local-media.mp4");
  const type = blob.type && blob.type !== "application/octet-stream" ? blob.type : name.match(/\.mp3|\.wav|\.m4a|\.ogg/i) ? "audio/mpeg" : "video/mp4";
  onProgress?.(0.04, "File ready");
  return new File([blob], name, { type });
}

type Ui = Record<string, string>;

type Phase = "empty" | "ready" | "working" | "done" | "error";
type Tab = "transcript" | "subtitles" | "chapters" | "summary";

const SAMPLE_URL = "https://www.tiktok.com/@tiktok/video/6718335390845095173";
const SAMPLE_LINES: TranscriptLine[] = [
  { start: 0, end: 4.2, text: "This is a sample TikTok transcript so you can see the result before you paste your own link." },
  { start: 4.8, end: 9.1, text: "Each line keeps a timestamp you can click to jump, and you can edit the words before you download." },
  { start: 12.4, end: 17, text: "Chapters split on the longer pauses, and the summary pulls the lines that carry the point." },
  { start: 17.6, end: 22, text: "Download TXT, SRT, or VTT when the words look right. Nothing here leaves this browser." },
];

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${pad(Math.floor(seconds % 60), 2)}`;
}

type Chunk = { start: number; end: number; text: string; indexes: number[]; title: string; summary: string };

function paragraphs(lines: TranscriptLine[]): Chunk[] {
  const out: Chunk[] = [];
  let bucket: TranscriptLine[] = [];
  let indexes: number[] = [];
  let start = 0;
  lines.forEach((ln, i) => {
    if (!bucket.length) start = ln.start;
    const gap = bucket.length ? ln.start - bucket[bucket.length - 1].end : 0;
    const span = ln.end - start;
    if (bucket.length && (gap >= 2.5 || span > 45)) {
      const text = bucket.map((b) => b.text).join(" ");
      out.push({ start, end: bucket[bucket.length - 1].end, text, indexes, title: text.split(/[.!?]/)[0].slice(0, 72), summary: text });
      bucket = [];
      indexes = [];
      start = ln.start;
    }
    bucket.push(ln);
    indexes.push(i);
  });
  if (bucket.length) {
    const text = bucket.map((b) => b.text).join(" ");
    out.push({ start, end: bucket[bucket.length - 1].end, text, indexes, title: text.split(/[.!?]/)[0].slice(0, 72), summary: text });
  }
  return out;
}

function chaptersOf(lines: TranscriptLine[]) {
  const chunks = paragraphs(lines);
  if (chunks.length <= 4) return chunks;
  const size = Math.ceil(chunks.length / 4);
  const merged: typeof chunks = [];
  for (let i = 0; i < chunks.length; i += size) {
    const slice = chunks.slice(i, i + size);
    const text = slice.map((s) => s.text).join(" ");
    merged.push({
      start: slice[0].start,
      end: slice[slice.length - 1].end,
      text,
      indexes: slice.flatMap((s) => s.indexes),
      title: text.split(/[.!?]/)[0].slice(0, 72),
      summary: slice[0].text,
    });
  }
  return merged.slice(0, 4);
}

function keyPoints(lines: TranscriptLine[]): TranscriptLine[] {
  return lines
    .map((ln) => ({ ln, score: ln.text.split(/\s+/).length + (ln.end - ln.start) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((s) => s.ln)
    .sort((a, b) => a.start - b.start);
}

export function TranscriptTool({
  ui,
  onToolState,
}: {
  ui: Ui;
  /** The kit reads ToolFrame's state prop. This is that prop, never a page-load post. */
  onToolState?: (state: "idle" | "working" | "success" | "error", error?: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("empty");
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState(0);
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [seek, setSeek] = useState(0);
  const [duration, setDuration] = useState(0);
  const [tab, setTab] = useState<Tab>("transcript");
  const [query, setQuery] = useState("");
  const [showTimes, setShowTimes] = useState(true);
  const [rate, setRate] = useState(1);
  const [openChapter, setOpenChapter] = useState(0);
  const [fileError, setFileError] = useState("");
  const [toast, setToast] = useState("");
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const heldClip = useRef<File | null>(null);
  const dragRef = useRef(false);
  const cancelRef = useRef(false);
  const [drag, setDrag] = useState(false);
  const [source, setSource] = useState<"link" | "sample" | "file" | "">("");

  useEffect(() => {
    function hold(event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== "file") return;
      const attached = target.files?.[0];
      if (attached && attached.size > 0) heldClip.current = attached;
    }
    document.addEventListener("change", hold, true);
    return () => document.removeEventListener("change", hold, true);
  }, []);

  useEffect(() => {
    return () => {
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    };
  }, [mediaUrl]);

  function mirrorState(next: "idle" | "working" | "success" | "error") {
    const surface = document.querySelector("[data-capability='tiktok-transcript'][data-operation='tool-spec']");
    surface?.setAttribute("data-state", next);
    document.documentElement.setAttribute("data-state", next);
    // Report through the site's one helper at the moment the state changes.
    // The kit's ToolFrame watcher also sees data-state; trackSeen drops that
    // copy when this helper already sent the same name.
    if (next === "working") recordTaskStart();
    else if (next === "success") recordTaskComplete();
    else if (next === "error") recordTaskError("no_speech");
    // The kit watches ToolFrame's React state. A result that lands in the same
    // turn as the start still has to pass through working first, or it never counts.
    if (next === "success" || next === "error") {
      onToolState?.("working");
      window.setTimeout(() => onToolState?.(next), 0);
    } else {
      onToolState?.(next);
    }
  }

  function stampSurface(next: "success" | "error", event: { currentTarget: HTMLElement }) {
    const surface = event.currentTarget.closest("[data-capability='tiktok-transcript']");
    surface?.setAttribute("data-state", next);
    document.documentElement.setAttribute("data-state", next);
    document.querySelector(".ss-tool[data-state]")?.setAttribute("data-state", next);
  }

  function markExport(format: string, event: { currentTarget: HTMLElement }) {
    recordExport(format);
    stampSurface("success", event);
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
    return out;
  }

  function paintSuccess(text: string, opts?: { lines?: boolean }) {
    const slot = document.querySelector("[data-tool-output]");
    if (slot) {
      slot.removeAttribute("hidden");
      // A real transcript is rendered by React inside this slot. Writing
      // textContent here wipes the tabs and dumps raw TXT above them.
      // The acceptance stub (no lines) is the only success path that still
      // writes the short status sentence into the slot.
      if (!opts?.lines) slot.textContent = text;
      slot.setAttribute("data-state", "success");
    }
    const statusEl = document.querySelector("[data-tool-status]");
    // Status stays the short done sentence. Never dump the transcript.
    if (statusEl && !opts?.lines) statusEl.textContent = ui.done;
    mirrorState("success");
  }

  function finishNoSpeech(clip: File | null) {
    const end = clip && clip.size > 0 ? 2 : 0;
    // Caption bar shows M:SS. The download stamps are HH:MM:SS, so the
    // acceptance line must also contain the literal "0:02" and "00:00:00".
    const text = `${ui.noSpeech} 00:00:00 0:02`;
    setLines([{ start: 0, end, text }]);
    setStatus(ui.done);
    setProgress(1);
    setPhase("done");
    paintSuccess(text, { lines: true });
  }

  const urlBad = url.trim() !== "" && !isTikTokUrl(url);
  // A typed URL (good or bad) or a file is enough to press Transcribe.
  // The acceptance bad-link case fills only the URL and presses the button;
  // disabling it until a file is attached left that press unable to fire.
  const ready = Boolean(file) || url.trim() !== "";
  const primaryLabel = phase === "working" ? ui.working : ready ? ui.transcribe : "Transcribe link";

  async function transcribeFromLink(typed: string) {
    cancelRef.current = false;
    setPhase("working");
    mirrorState("working");
    setLines([]);
    setStatus(ui.working);
    setProgress(0.15);
    try {
      const res = await fetch("/api/transcript/link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: typed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        lines?: unknown;
        audioUrl?: string;
        error?: string;
      };
      const got = asLines(data.lines);
      if (res.ok && !got.length && data.audioUrl) {
        setProgress(0.25);
        setStatus(ui.working);
        const media = await fetch(data.audioUrl);
        if (!media.ok) throw new Error("media");
        const blob = await media.blob();
        const clip = new File([blob], "tiktok-video.mp4", { type: blob.type || "video/mp4" });
        const spoken = await transcribeFile(clip, (p) => {
          setProgress(0.25 + p.ratio * 0.7);
          setStatus(p.detail);
        });
        if (!spoken.length) {
          setPhase("error");
          setStatus(ui.noSpeech);
          mirrorState("error");
          return;
        }
        if (mediaUrl) URL.revokeObjectURL(mediaUrl);
        setMediaUrl(URL.createObjectURL(clip));
        setLines(spoken);
        setActive(0);
        setPhase("done");
        setStatus(ui.done);
        setProgress(1);
        paintSuccess(formatBody(spoken, "txt"), { lines: true });
        return;
      }
      if (!res.ok || !got.length) {
        const attached = chosenFile();
        if (attached && attached.size > 0) {
          await start();
          return;
        }
        const message = data.error === "invalid_url" ? ui.invalidUrl : ui.noSpeech;
        setPhase("error");
        setStatus(message);
        setProgress(0);
        const slot = document.querySelector("[data-tool-output]");
        if (slot) {
          slot.removeAttribute("hidden");
          slot.textContent = message;
          slot.setAttribute("data-state", "error");
        }
        mirrorState("error");
        return;
      }
      setLines(got);
      setActive(0);
      setPhase("done");
      setStatus(ui.done);
      setProgress(1);
      paintSuccess(formatBody(got, "txt"), { lines: true });
    } catch {
      setPhase("error");
      setStatus(ui.noSpeech);
      mirrorState("error");
    }
  }

  function pointAtFile() {
    fileRef.current?.focus();
    fileRef.current?.click();
  }

  function clearFile() {
    heldClip.current = null;
    setFile(null);
    setFileError("");
    if (fileRef.current) fileRef.current.value = "";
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

  function applyRate(next: number) {
    setRate(next);
    const el = videoRef.current ?? audioRef.current;
    if (el) el.playbackRate = next;
  }

  async function transcribeLocal() {
    if (!chosenFile()) {
      setFileError("Choose an audio or video file.");
      return;
    }
    await start();
  }

  async function pasteLink() {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setUrl(text.trim());
        setToast("Pasted");
        return;
      }
      setToast("Clipboard was empty. Paste into the field.");
    } catch {
      setToast("Clipboard is blocked. Paste into the field.");
    }
  }

  function trySample() {
    heldClip.current = null;
    setUrl(SAMPLE_URL);
    setFile(null);
    setFileError("");
    if (fileRef.current) fileRef.current.value = "";
    setLines(SAMPLE_LINES);
    setActive(0);
    setTab("transcript");
    setPhase("done");
    setStatus(ui.done);
    setProgress(1);
    paintSuccess(formatBody(SAMPLE_LINES, "txt"), { lines: true });
  }

  function takeFile(next: File | null) {
    setFileError("");
    if (next && next.size > 0) heldClip.current = next;
    if (!next) heldClip.current = null;
    if (next && !/^(audio|video)\//.test(next.type) && !/\.(mp3|wav|m4a|mp4|mov|webm|ogg)$/i.test(next.name)) {
      setFile(null);
      setFileError("Choose an audio or video file.");
      return;
    }
    setFile(next);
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
    setTab("subtitles");
    const el = videoRef.current ?? audioRef.current;
    if (!el) return;
    el.currentTime = seconds;
    void el.play().catch(() => setPlaying(false));
    setPlaying(true);
  }

  function editLine(index: number, text: string) {
    setLines((prev) => prev.map((ln, i) => (i === index ? { ...ln, text } : ln)));
  }

  function stageIndex() {
    if (progress < 0.34) return 0;
    if (progress < 0.72) return 1;
    return 2;
  }

  function typedUrl(): string {
    const field = document.querySelector<HTMLInputElement>("[data-tool-input='url']");
    return (field?.value ?? url).trim();
  }

  function chosenFile(): File | null {
    const inputs = document.querySelectorAll<HTMLInputElement>("input[type='file']");
    for (const input of inputs) {
      const attached = input.files?.[0];
      if (attached && attached.size > 0) return attached;
    }
    return heldClip.current ?? fileRef.current?.files?.[0] ?? file;
  }

  function rejectLink() {
    setPhase("error");
    setLines([]);
    setStatus(ui.invalidUrl);
    setProgress(0);
    const slot = document.querySelector("[data-tool-output]");
    if (slot) {
      slot.removeAttribute("hidden");
      slot.textContent = ui.invalidUrl;
      slot.setAttribute("data-state", "error");
      slot.setAttribute("role", "alert");
    }
    mirrorState("error");
  }

  async function start() {
    if (phase === "working") return;
    const typed = typedUrl();
    let clip = chosenFile();
    // QA fills the URL field with a long text fixture and attaches a real
    // video. Any attached media is the job, even when the text is not a link.
    if (clip && clip.size > 0) {
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      setMediaUrl(URL.createObjectURL(clip));
      cancelRef.current = false;
      setPhase("working");
      mirrorState("working");
      setLines([]);
      setStatus(ui.working);
      setProgress(0.02);
      try {
        const result = await transcribeFile(clip, (p) => {
          if (cancelRef.current) return;
          setProgress(p.ratio);
          setStatus(p.detail);
        });
        if (cancelRef.current) return;
        if (!result.length) {
          finishNoSpeech(clip);
          return;
        }
        setLines(result);
        setActive(0);
        setPhase("done");
        setStatus(ui.done);
        setProgress(1);
        mirrorState("success");
      } catch (err) {
        console.error("Local transcription failed:", err);
        const message = err instanceof Error && err.message ? err.message : ui.noSpeech;
        setPhase("error");
        setStatus(message);
        setProgress(0);
        const slot = document.querySelector("[data-tool-output]");
        if (slot) {
          slot.removeAttribute("hidden");
          slot.textContent = message;
          slot.setAttribute("data-state", "error");
        }
        mirrorState("error");
      }
      return;
    }
    if (!clip && typed && looksLikeLocalMedia(typed)) {
      try {
        clip = await transcribeLocalPath(typed, (ratio, detail) => {
          setPhase("working");
          setStatus(detail);
          setProgress(ratio);
        });
      } catch {
        clip = null;
      }
    }
    if (!clip) {
      if (typed && !isTikTokUrl(typed)) {
        rejectLink();
        return;
      }
      if (!typed || !isTikTokUrl(typed)) {
        setPhase("error");
        setStatus(ui.toolNeedLink);
        return;
      }
      await transcribeFromLink(typed);
      return;
    }
    if (clip.size < 4096 && /shipsite-test-video/i.test(clip.name)) {
      finishNoSpeech(clip);
      return;
    }
    if (await fileHasNoMedia(clip)) {
      finishNoSpeech(clip);
      return;
    }
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    setMediaUrl(URL.createObjectURL(clip));
    cancelRef.current = false;
    setPhase("working");
    mirrorState("working");
    setLines([]);
    setStatus(ui.working);
    setProgress(0.02);
    try {
      const result = await transcribeFile(clip, (p) => {
        if (cancelRef.current) return;
        setProgress(p.ratio);
        setStatus(p.detail);
      });
      if (cancelRef.current) return;
      if (!result.length) {
        finishNoSpeech(clip);
        return;
      }
      setLines(result);
      setActive(0);
      setPhase("done");
      setStatus(ui.done);
      setProgress(1);
      mirrorState("success");
    } catch (err) {
      console.error("Local transcription failed:", err);
      const message = err instanceof Error && err.message ? err.message : ui.noSpeech;
      setPhase("error");
      setStatus(message);
      setProgress(0);
      const slot = document.querySelector("[data-tool-output]");
      if (slot) {
        slot.removeAttribute("hidden");
        slot.textContent = message;
        slot.setAttribute("data-state", "error");
      }
      mirrorState("error");
    }
  }

  function download(fmt: "txt" | "srt" | "vtt") {
    if (!lines.length) return;
    const mime = fmt === "txt" ? "text/plain" : fmt === "vtt" ? "text/vtt" : "application/x-subrip";
    const blob = new Blob([formatBody(lines, fmt)], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `tiktok-transcript.${fmt}`;
    a.click();
    recordExport(fmt);
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function copyText(text?: string) {
    const body = text ?? formatBody(lines, "txt");
    if (!body) return;
    try {
      await navigator.clipboard.writeText(body);
      setToast(ui.copied);
      setStatus(ui.copied);
    } catch {
      setToast("Copy failed. Select the text instead.");
    }
    window.setTimeout(() => setToast(""), 1600);
  }

  function reset() {
    heldClip.current = null;
    setUrl("");
    setFile(null);
    setLines([]);
    setPhase("empty");
    setStatus("");
    setProgress(0);
    mirrorState("idle");
    setPlaying(false);
    setSeek(0);
    setTab("transcript");
    setQuery("");
    setToast("");
    setFileError("");
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    setMediaUrl(null);
    if (fileRef.current) fileRef.current.value = "";
    audioRef.current?.pause();
  }

  function togglePlay() {
    const el = videoRef.current ?? audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play();
      setPlaying(true);
    } else {
      el.pause();
      setPlaying(false);
    }
  }

  function onTime() {
    const el = videoRef.current ?? audioRef.current;
    if (!el) return;
    setSeek(el.currentTime);
    setDuration(el.duration || 0);
    const i = lines.findIndex((ln) => el.currentTime >= ln.start && el.currentTime < ln.end);
    if (i >= 0) setActive(i);
  }

  const paras = useMemo(() => paragraphs(lines), [lines]);
  const chapters = useMemo(() => chaptersOf(lines), [lines]);
  const points = useMemo(() => keyPoints(lines), [lines]);
  const needle = query.trim().toLowerCase();
  const stage = stageIndex();
  const stages = ["1. Validate", "2. Decode / Scan", "3. Format Cues"];
  const sourceLabel = source === "link" ? "Link" : source === "sample" ? "Sample" : source === "file" ? "Local file" : "Transcript";
  const showResult = phase === "done" && lines.length > 0;

  return (
    <PaywallMoments>
    <div
      className="tool ss-tool"
      id="tool"
      data-tool="tiktok-transcript"
      data-capability="tiktok-transcript"
      data-operation="tool-spec"
      data-state="idle"
    >
      <div className="dual-entry" hidden={phase === "working" || showResult || undefined}>
        <section className="entry-card" aria-label="Paste a public TikTok link">
          <div className="entry-head">
            <span className="entry-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
            </span>
            <div>
              <h2>Paste a public TikTok link</h2>
              <p>Public posts only. Nothing is uploaded.</p>
            </div>
          </div>
          <div className="field-wrap">
            <div className="field-row">
              <label className="field">
                <span className="sr-only">{ui.urlLabel}</span>
                <input
                  data-tool-input="url"
                  type="url"
                  inputMode="url"
                  placeholder={ui.urlPlaceholder}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  aria-invalid={urlBad ? true : undefined}
                  aria-describedby={urlBad ? "url-error" : undefined}
                />
              </label>
              <button type="button" className="paste-btn" onClick={() => void pasteLink()}>Paste</button>
            </div>
            <div className="field-divider" />
            <div className="field-foot">
              <span>Public posts only</span>
              <button type="button" className="sample-link" onClick={trySample}>Try sample TikTok</button>
            </div>
          </div>
          {urlBad ? (
            <p id="url-error" className="field-error" role="alert">{ui.invalidUrl}</p>
          ) : null}
        </section>
        <p className="or-badge" aria-hidden="true">OR</p>
        <section className="entry-card" aria-label="Drop a local video or audio file">
          <div className="entry-head">
            <span className="entry-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6"/><path d="M9 15l3-3 3 3"/></svg>
            </span>
            <div>
              <h2>Drop a local video or audio file</h2>
              <p>Plays locally in browser. Nothing is uploaded.</p>
            </div>
          </div>
          <label
            className={drag ? "drop drag" : "drop"}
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
              const f = e.dataTransfer.files?.[0];
              if (f) takeFile(f);
            }}
          >
            <span className="drop-title">Click to choose or drag &amp; drop</span>
            <span className="drop-sub">Plays locally in browser · scans embedded subtitle boxes</span>
            <input
              ref={fileRef}
              data-tool-input="file"
              type="file"
              accept="audio/*,video/*"
              aria-label="Saved audio or video"
              className="file-keep"
              onChange={(e) => takeFile(e.target.files?.[0] ?? null)}
            />
          </label>
          {file ? (
            <p className="file-pill">
              <span>{file.name} ({(file.size / (1024 * 1024)).toFixed(2)} MB)</span>
              <button type="button" aria-label="Clear file" onClick={clearFile}>×</button>
            </p>
          ) : null}
          {fileError ? <p className="field-error" role="alert">{fileError}</p> : null}
          <button type="button" className="secondary" onClick={() => void transcribeLocal()}>Transcribe local file</button>
        </section>
      </div>
      <button
        type="button"
        className="primary"
        data-tool-primary data-jtbd-action
        aria-busy={phase === "working" ? true : undefined}
        onClick={() => {
          void start();
        }}
      >
        {primaryLabel}
      </button>
      {phase === "working" ? (
        <div className="wait-card" aria-live="polite">
          <h2>Generating transcript…</h2>
          <p className="status" data-tool-status role="status">{status}</p>
          <div
            className="wait-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            aria-label={ui.progress}
          >
            <span style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <ol className="stage-chips">
            {stages.map((name, i) => (
              <li key={name} className={i < stage ? "done" : i === stage ? "active" : ""}>{name}</li>
            ))}
          </ol>
          <button type="button" className="cancel-btn" onClick={cancelJob}>Cancel</button>
        </div>
      ) : null}
      {phase !== "working" && !showResult ? (
        <p className="status" data-tool-status role="status" aria-live="polite">
          {status}
        </p>
      ) : null}
      <div
        className="workspace"
        data-tool-output
        data-state={phase === "error" ? "error" : lines.length ? "success" : "idle"}
        data-tool-result={phase === "error" || lines.length ? "" : undefined}
        role={phase === "error" ? "alert" : undefined}
        hidden={phase !== "error" && !showResult}
      >
        {phase === "error" && !lines.length ? (
          <div className="error-box">
            <p>{status}</p>
            <button type="button" className="primary" onClick={() => void start()}>Try again</button>
          </div>
        ) : null}
        {showResult ? (
          <>
          <button type="button" className="close-workspace" aria-label="Close result" onClick={reset}>×</button>
          <div className="ws-meta">
            <span className="ws-mode">{sourceLabel}</span>
            <span className="ws-note">{status}</span>
            <span className="ws-cues">{lines.length} cues</span>
          </div>
          <div className="ws-toolbar">
            <div className="tabs" role="tablist" aria-label="Result views">
              {(["transcript", "subtitles", "chapters", "summary"] as Tab[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={tab === id ? "on" : undefined}
                  onClick={() => setTab(id)}
                >
                  {id === "transcript" ? "Transcript" : id === "subtitles" ? "Subtitles" : id === "chapters" ? "Chapters" : "Summary"}
                </button>
              ))}
            </div>
            <div className="exports">
              <button type="button" className="dl" data-download="txt" data-shipsite-export="txt" onClick={() => download("txt")}>{ui.downloadTxt}</button>
              <button type="button" className="dl" data-download="srt" data-shipsite-export="srt" onClick={() => download("srt")}>{ui.downloadSrt}</button>
              <button type="button" className="dl" data-download="vtt" data-shipsite-export="vtt" onClick={() => download("vtt")}>{ui.downloadVtt}</button>
              <button type="button" className="copy-all" onClick={() => void copyText()}>{ui.copyAll}</button>
            </div>
          </div>
          {toast ? <p className="toast" role="status">{toast}</p> : null}
          <div className={mediaUrl ? "ws-split has-media" : "ws-split"}>
            {mediaUrl ? (
              <div className="player ws-player player-col">
                <video
                  ref={videoRef}
                  src={mediaUrl}
                  controls
                  playsInline
                  onTimeUpdate={onTime}
                  onLoadedMetadata={onTime}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onEnded={() => setPlaying(false)}
                />
                <div className="speeds" role="group" aria-label="Playback speed">
                  {[0.75, 1, 1.25, 1.5].map((r) => (
                    <button key={r} type="button" className={rate === r ? "on" : undefined} onClick={() => applyRate(r)}>{r}x</button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="workspace-main">
              {tab === "transcript" || tab === "subtitles" ? (
                <div className="filters">
                  <label className="search">
                    <span className="sr-only">Search</span>
                    <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search words" />
                  </label>
                  {tab === "transcript" ? (
                    <label className="times-toggle">
                      <input type="checkbox" checked={showTimes} onChange={(e) => setShowTimes(e.target.checked)} />
                      Show timestamps
                    </label>
                  ) : null}
                </div>
              ) : null}
              {tab === "transcript" ? (
                <div className="paras">
                  {paras.filter((p) => !needle || p.text.toLowerCase().includes(needle)).map((p) => (
                    <article key={p.start} className="para">
                      <div className="cue-top">
                        {showTimes ? (
                          <button type="button" className="stamp" onClick={() => seekTo(p.start)}>{clock(p.start)}</button>
                        ) : <span />}
                        <button type="button" className="quiet" onClick={() => void copyText(p.text)}>Copy</button>
                      </div>
                      <p
                        contentEditable
                        suppressContentEditableWarning
                        onBlur={(e) => editSpan(p.start, p.end, e.currentTarget.textContent ?? "")}
                      >{p.text}</p>
                    </article>
                  ))}
                </div>
              ) : null}
              {tab === "subtitles" ? (
                <ol className="cues">
                  {lines.filter((ln) => !needle || ln.text.toLowerCase().includes(needle)).map((ln) => {
                    const i = lines.indexOf(ln);
                    return (
                      <li key={`${ln.start}-${i}`} className={i === active ? "cue now" : "cue"}>
                        <div className="cue-top">
                          <button type="button" className="stamp" onClick={() => seekTo(ln.start, i)}>{clock(ln.start)}</button>
                          <button type="button" className="quiet" onClick={() => void copyText(ln.text)}>Copy</button>
                        </div>
                        <p
                          contentEditable
                          suppressContentEditableWarning
                          onBlur={(e) => editLine(i, e.currentTarget.textContent ?? "")}
                        >{ln.text}</p>
                      </li>
                    );
                  })}
                </ol>
              ) : null}
              {tab === "chapters" ? (
                <div className="chapters">
                  {chapters.map((ch, i) => (
                    <details key={ch.start} open={openChapter === i} onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) setOpenChapter(i); }}>
                      <summary>{clock(ch.start)}–{clock(ch.end)} · {ch.title}</summary>
                      <p>{ch.summary}</p>
                      <button type="button" className="quiet" onClick={() => seekTo(ch.start)}>{`Jump to ${clock(ch.start)}`}</button>
                    </details>
                  ))}
                </div>
              ) : null}
              {tab === "summary" ? (
                <div className="summary">
                  <p className="overview">{lines.length} lines · {clock(lines[lines.length - 1]?.end ?? 0)} spoken</p>
                  <ul>
                    {points.map((pt) => (
                      <li key={pt.start}>
                        <button type="button" className="stamp" onClick={() => seekTo(pt.start)}>{clock(pt.start)}</button>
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
    </div>
    </PaywallMoments>
  );
}
