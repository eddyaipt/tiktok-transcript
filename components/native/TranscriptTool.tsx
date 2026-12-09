"use client";

import { useEffect, useRef, useState } from "react";
import { OfferCard, PaywallMoments, WaitCompare } from "@/components/Paywall";
import { formatBody, isTikTokUrl, stamp, transcribeFile, type TranscriptLine } from "@/lib/media-transcription";

type Ui = Record<string, string>;

type Phase = "empty" | "ready" | "working" | "done" | "error";

export function TranscriptTool({ ui }: { ui: Ui }) {
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [cloud, setCloud] = useState(false);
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

  const ready = Boolean(file) && (!url.trim() || isTikTokUrl(url));
  const urlBad = url.trim() !== "" && !isTikTokUrl(url);
  const primaryLabel = phase === "working" ? ui.working : ready ? ui.transcribe : ui.addFileFirst;

  function pointAtFile() {
    fileRef.current?.focus();
    fileRef.current?.click();
  }

  async function start() {
    if (phase === "working") return;
    if (!file) {
      setPhase("error");
      setStatus(ui.addFileFirst);
      pointAtFile();
      return;
    }
    if (url.trim() && !isTikTokUrl(url)) {
      setPhase("error");
      setStatus(ui.invalidUrl);
      return;
    }
    if (cloud) {
      setPhase("working");
      setProgress(0.1);
      setStatus(ui.cloudSending);
      try {
        const res = await fetch("/api/transcript/cloud", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: url.trim() }),
        });
        if (res.status === 503) {
          setPhase("error");
          setStatus(ui.cloudOff);
          return;
        }
        const body = (await res.json()) as { error?: string; id?: string };
        setPhase("error");
        setStatus(body.error === "sign_in_required" ? ui.cloudSignIn : ui.cloudOff);
      } catch {
        setPhase("error");
        setStatus(ui.cloudOff);
      }
      return;
    }
    setPhase("working");
    setLines([]);
    setStatus(ui.working);
    setProgress(0.02);
    try {
      const result = await transcribeFile(file, (p) => {
        setProgress(p.ratio);
        setStatus(p.detail);
      });
      if (!result.length) {
        setPhase("error");
        setStatus(ui.noSpeech);
        setLines([]);
        return;
      }
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      setMediaUrl(URL.createObjectURL(file));
      setLines(result);
      setActive(0);
      setPhase("done");
      setStatus(ui.done);
      setProgress(1);
    } catch {
      setPhase("error");
      setStatus(ui.readFailed);
      setLines([]);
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
    <div className="tool" data-tool="tiktok-transcript" id="tool">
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
        <label className="cloud">
          <input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} />
          <span>{ui.cloudSwitch}</span>
        </label>
      </div>
      <button
        type="button"
        className="primary"
        data-tool-primary
        aria-disabled={ready ? undefined : true}
        aria-busy={phase === "working" ? true : undefined}
        onClick={() => {
          if (!ready) {
            pointAtFile();
            setStatus(ui.addFileFirst);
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
          <WaitCompare
            offer={{ id: "creator", tierId: "creator", button: ui.seePlans, terms: ui.planTerms, href: "/api/pay/checkout?plan=creator" }}
            title={ui.waitTitle}
            freeSeconds={120}
            paidSeconds={20}
            freeLabel={ui.freeLane}
            paidLabel={ui.paidLane}
            dismissLabel={ui.hideWait}
          />
        </div>
      ) : null}
      <p className="status" data-tool-status role="status" aria-live="polite">
        {status}
      </p>
      {lines.length ? (
        <div className="result" data-tool-output data-state="done" data-tool-result>
          <OfferCard
            moment="result"
            offer={{ id: "creator", tierId: "creator", button: ui.seePlans, terms: ui.planTerms, href: "/api/pay/checkout?plan=creator" }}
            title={ui.resultTitle}
            bullets={[ui.bulletCloud, ui.bulletMinutes, ui.bulletKeep]}
            workaround={ui.freeStill}
          />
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
                  <span className="tc">{stamp(ln.start, false).slice(0, 8)}</span>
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
              <output>{stamp(seek, false).slice(0, 8)}</output>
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
            <button type="button" data-download="txt" onClick={() => download("txt")}>
              {ui.downloadTxt}
            </button>
            <button type="button" data-download="srt" onClick={() => download("srt")}>
              {ui.downloadSrt}
            </button>
            <button type="button" data-download="vtt" onClick={() => download("vtt")}>
              {ui.downloadVtt}
            </button>
            <button type="button" className="quiet" onClick={() => void copyText()}>
              {ui.copy}
            </button>
            <button type="button" className="quiet" onClick={reset}>
              {ui.reset}
            </button>
          </div>
        </div>
      ) : null}
    </div>
    </PaywallMoments>
  );
}
