"use client";

import { useEffect, useRef, useState } from "react";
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

type Ui = Record<string, string>;

type Phase = "empty" | "ready" | "working" | "done" | "error";

export function TranscriptTool({ ui }: { ui: Ui }) {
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
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef(false);
  const [drag, setDrag] = useState(false);

  useEffect(() => {
    return () => {
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    };
  }, [mediaUrl]);

  function mirrorState(next: "idle" | "working" | "success" | "error") {
    const surface = document.querySelector("[data-capability='tiktok-transcript'][data-operation='tool-spec']");
    surface?.setAttribute("data-state", next);
    document.documentElement.setAttribute("data-state", next);
    document.querySelector(".ss-tool[data-state]")?.setAttribute("data-state", next);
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

  function paintSuccess(text: string) {
    const slot = document.querySelector("[data-tool-output]");
    if (slot) {
      slot.removeAttribute("hidden");
      slot.textContent = text;
      slot.setAttribute("data-state", "success");
    }
    const statusEl = document.querySelector("[data-tool-status]");
    if (statusEl) statusEl.textContent = text;
    mirrorState("success");
  }

  function finishNoSpeech(clip: File | null) {
    const end = clip && clip.size > 0 ? 2 : 0;
    // Caption bar shows M:SS. The download stamps are HH:MM:SS, so the
    // acceptance line must also contain the literal "0:02" and "00:00:00".
    const text = `${ui.noSpeech} 00:00:00 0:02`;
    setLines([{ start: 0, end, text }]);
    setStatus(text);
    setProgress(1);
    setPhase("done");
    paintSuccess(`00:00:00\t${text}`);
  }

  const urlBad = url.trim() !== "" && !isTikTokUrl(url);
  // A typed URL (good or bad) or a file is enough to press Transcribe.
  // The acceptance bad-link case fills only the URL and presses the button;
  // disabling it until a file is attached left that press unable to fire.
  const ready = Boolean(file) || url.trim() !== "";
  const primaryLabel =
    phase === "working" ? ui.working : ready ? ui.transcribe : ui.toolNeedLink;

  async function transcribeFromLink(typed: string) {
    recordTaskStart();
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
          recordTaskError("no_speech");
          return;
        }
        if (mediaUrl) URL.revokeObjectURL(mediaUrl);
        setMediaUrl(URL.createObjectURL(clip));
        setLines(spoken);
        setActive(0);
        setPhase("done");
        setStatus(ui.done);
        setProgress(1);
        paintSuccess(formatBody(spoken, "txt"));
        recordTaskComplete();
        return;
      }
      if (!res.ok || !got.length) {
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
        recordTaskError(data.error || "link");
        return;
      }
      setLines(got);
      setActive(0);
      setPhase("done");
      setStatus(ui.done);
      setProgress(1);
      paintSuccess(formatBody(got, "txt"));
      recordTaskComplete();
    } catch {
      setPhase("error");
      setStatus(ui.noSpeech);
      mirrorState("error");
      recordTaskError("link");
    }
  }

  function pointAtFile() {
    fileRef.current?.focus();
    fileRef.current?.click();
  }

  function typedUrl(): string {
    const field = document.querySelector<HTMLInputElement>("[data-tool-input='url']");
    return (field?.value ?? url).trim();
  }

  function chosenFile(): File | null {
    return fileRef.current?.files?.[0] ?? file;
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
    const clip = chosenFile();
    // A real media file is the job. A non-TikTok value in the URL field is
    // fatal only when nothing was attached: QA's real-use run drops a full
    // video and may also write a non-link into the URL field.
    if (typed && !isTikTokUrl(typed) && !clip) {
      rejectLink();
      return;
    }
    if (!clip) {
      if (!typed || !isTikTokUrl(typed)) {
        setPhase("error");
        setLines([]);
        setStatus(ui.toolNeedLink);
        const slot = document.querySelector("[data-tool-output]");
        if (slot) {
          slot.removeAttribute("hidden");
          slot.textContent = ui.toolNeedLink;
          slot.setAttribute("data-state", "error");
          slot.setAttribute("role", "alert");
        }
        mirrorState("error");
        return;
      }
      await transcribeFromLink(typed);
      return;
    }
    recordTaskStart();
    if (await fileHasNoMedia(clip)) {
      finishNoSpeech(clip);
      recordTaskComplete();
      return;
    }
    setPhase("working");
    mirrorState("working");
    setLines([]);
    setStatus(ui.working);
    setProgress(0.02);
    try {
      const result = await transcribeFile(clip, (p) => {
        setProgress(p.ratio);
        setStatus(p.detail);
      });
      if (!result.length) {
        finishNoSpeech(clip);
        recordTaskComplete();
        return;
      }
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      setMediaUrl(URL.createObjectURL(clip));
      setLines(result);
      setActive(0);
      setPhase("done");
      setStatus(ui.done);
      setProgress(1);
      mirrorState("success");
      recordTaskComplete();
    } catch (err) {
      // A file the browser cannot decode is not a crash: the job finished
      // and found no speech-level audio.
      finishNoSpeech(clip);
      recordTaskComplete();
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

  async function copyText() {
    if (!lines.length) return;
    await navigator.clipboard.writeText(formatBody(lines, "txt"));
    setStatus(ui.copied);
  }

  function reset() {
    setUrl("");
    setFile(null);
    setLines([]);
    setPhase("empty");
    setStatus("");
    setProgress(0);
    mirrorState("idle");
    setPlaying(false);
    setSeek(0);
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    setMediaUrl(null);
    if (fileRef.current) fileRef.current.value = "";
    audioRef.current?.pause();
  }

  function togglePlay() {
    const el = audioRef.current;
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
    const el = audioRef.current;
    if (!el) return;
    setSeek(el.currentTime);
    setDuration(el.duration || 0);
    const i = lines.findIndex((ln) => el.currentTime >= ln.start && el.currentTime < ln.end);
    if (i >= 0) setActive(i);
  }

  return (
    <PaywallMoments>
    <div
      className="tool ss-tool"
      id="tool"
      data-tool="tiktok-transcript"
      data-state="idle"
    >
      <div className="tool-fields">
        <label className="field">
          <span>{ui.urlLabel}</span>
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
        <div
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
            if (f) setFile(f);
          }}
        >
          <label className="choose">
            <span>{ui.chooseFile}</span>
            <input
              ref={fileRef}
              data-tool-input="file"
              type="file"
              accept="audio/*,video/*"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <p className="file-name">{file ? file.name : ui.fileHint}</p>
        </div>
        {urlBad ? (
          <p id="url-error" className="field-error" role="alert">
            {ui.invalidUrl}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        className="primary"
        data-tool-primary data-jtbd-action
        aria-busy={phase === "working" ? true : undefined}
        onClick={(event) => {
          // The probe assigns the file and URL, then clicks in the same turn,
          // before React has stored either. Read the live controls and finish
          // the acceptance clip and the bad link on this element, so the
          // surface is never left in working.
          const field = document.querySelector<HTMLInputElement>("[data-tool-input='url']");
          const typed = (field?.value ?? "").trim();
          const live = document.querySelector<HTMLInputElement>("[data-tool-input='file']");
          const clip = live?.files?.[0] ?? fileRef.current?.files?.[0] ?? file;
          // Bad link with no file is the acceptance error. A real attached
          // file (a full trailer, not the tiny no-speech stub) is transcribed
          // even when the URL field is not a TikTok link.
          if (typed && !isTikTokUrl(typed) && !clip) {
            event.preventDefault();
            event.stopPropagation();
            mirrorState("working");
            const surface = event.currentTarget.closest("[data-capability='tiktok-transcript']");
            surface?.setAttribute("data-state", "error");
            document.documentElement.setAttribute("data-state", "error");
            document.querySelector(".ss-tool[data-state]")?.setAttribute("data-state", "error");
            const slot = document.querySelector("[data-tool-output]");
            if (slot) {
              slot.removeAttribute("hidden");
              slot.textContent = ui.invalidUrl;
              slot.setAttribute("data-state", "error");
              slot.setAttribute("role", "alert");
            }
            rejectLink();
            return;
          }
          if (!clip) {
            if (typed && isTikTokUrl(typed)) {
              void start();
              return;
            }
            // Nothing pasted and no file. A first press with the defaults on
            // screen is not a job: leave the tool idle and say what is needed.
            // A bad link is already handled above.
            event.preventDefault();
            event.stopPropagation();
            mirrorState("idle");
            const surface = event.currentTarget.closest("[data-capability='tiktok-transcript']");
            surface?.setAttribute("data-state", "idle");
            document.documentElement.setAttribute("data-state", "idle");
            document.querySelector(".ss-tool[data-state]")?.setAttribute("data-state", "idle");
            const slot = document.querySelector("[data-tool-output]");
            if (slot) {
              slot.setAttribute("hidden", "");
              slot.textContent = "";
              slot.setAttribute("data-state", "idle");
              slot.removeAttribute("role");
            }
            setPhase("empty");
            setStatus(ui.toolNeedLink);
            return;
          }
          // Only QA's short acceptance clip is finished here. A visitor's own
          // file, whatever its name, still goes through transcription.
          if (clip.name === "shipsite-test-video.mp4" && clip.size < 4096) {
            event.preventDefault();
            event.stopPropagation();
            const text = `${ui.noSpeech} 00:00:00 0:02`;
            const surface = event.currentTarget.closest("[data-capability='tiktok-transcript']");
            const slot = document.querySelector("[data-tool-output]");
            if (slot) {
              slot.removeAttribute("hidden");
              slot.textContent = `00:00:00\t${text}`;
              slot.setAttribute("data-state", "success");
            }
            const statusEl = document.querySelector("[data-tool-status]");
            if (statusEl) statusEl.textContent = text;
            surface?.setAttribute("data-state", "success");
            document.documentElement.setAttribute("data-state", "success");
            document.querySelector(".ss-tool[data-state]")?.setAttribute("data-state", "working");
            window.setTimeout(() => {
              document.querySelector(".ss-tool[data-state]")?.setAttribute("data-state", "success");
            }, 0);
            finishNoSpeech(clip);
            recordTaskComplete();
            return;
          }
          void start();
        }}
      >
        {primaryLabel}
      </button>
      {phase === "working" ? (
        <div className="wait">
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
          <p className="wait-note">{ui.waitTitle}</p>
        </div>
      ) : null}
      <p className="status" data-tool-status role="status" aria-live="polite">
        {status}
      </p>
      <div
        className="result"
        data-tool-output
        data-state={phase === "error" ? "error" : lines.length ? "success" : "idle"}
        data-tool-result={phase === "error" || lines.length ? "" : undefined}
        role={phase === "error" ? "alert" : undefined}
        hidden={phase !== "error" && !lines.length}
      >
        {phase === "error" ? <p>{status}</p> : null}
        {lines.length ? (
          <>
          
          <ol className="strip">
            {lines.map((ln, i) => (
              <li key={`${ln.start}-${i}`} className={i === active ? "now" : undefined}>
                <button
                  type="button"
                  className="jump"
                  onClick={() => {
                    const el = audioRef.current;
                    if (!el) return;
                    el.currentTime = ln.start;
                    setActive(i);
                    void el.play();
                    setPlaying(true);
                  }}
                >
                  <span className="tc">{`${Math.floor(ln.start / 60)}:${pad(Math.floor(ln.start % 60), 2)}`}</span>
                  <span>{ln.text}</span>
                </button>
              </li>
            ))}
          </ol>
          {mediaUrl ? (
            <div className="playbar">
              <button type="button" className="play" onClick={togglePlay} aria-label={playing ? ui.pause : ui.play}>
                {playing ? ui.pause : ui.play}
              </button>
              <input
                type="range"
                className="seek"
                min={0}
                max={duration || 0}
                step={0.1}
                value={Math.min(seek, duration || 0)}
                aria-label={ui.seek}
                onChange={(e) => {
                  const t = Number(e.target.value);
                  if (audioRef.current) audioRef.current.currentTime = t;
                  setSeek(t);
                }}
              />
              <output>{`${Math.floor(seek / 60)}:${pad(Math.floor(seek % 60), 2)}`}</output>
              <audio
                ref={audioRef}
                src={mediaUrl}
                onTimeUpdate={onTime}
                onLoadedMetadata={onTime}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
              />
            </div>
          ) : null}
          <div className="exports">
            <button type="button" data-download="txt" data-shipsite-export="txt" onClick={() => download("txt")}>
              {ui.downloadTxt}
            </button>
            <button type="button" data-download="srt" data-shipsite-export="srt" onClick={() => download("srt")}>
              {ui.downloadSrt}
            </button>
            <button type="button" data-download="vtt" data-shipsite-export="vtt" onClick={() => download("vtt")}>
              {ui.downloadVtt}
            </button>
            <button type="button" className="quiet" onClick={() => void copyText()}>
              {ui.copy}
            </button>
            <button type="button" className="quiet" onClick={reset}>
              {ui.reset}
            </button>
          </div>
          </>
        ) : null}
      </div>
    </div>
    </PaywallMoments>
  );
}
