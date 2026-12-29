"use client";

import * as React from "react";
import { MonitorPlay, Square, Upload, Video } from "lucide-react";
import { useRouter } from "next/navigation";
import { CHAT_UPLOAD_MAX_BYTES } from "@waka/protocol/chat-upload-limits";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { authClient } from "@/lib/auth/client";
import { stageChatFile } from "@/lib/chat-handoff";
import { useLocale } from "@/lib/i18n";

// Background tabs may deliver the final timer and media chunk late.
const limit = 295;
const stopBytes = CHAT_UPLOAD_MAX_BYTES - 5 * 1024 ** 2;
const stopStream = (stream?: MediaStream) => stream?.getTracks().forEach(track => track.stop());

export function WalkthroughRecorder({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const [open, setOpen] = React.useState(false);
  const userId = authClient.useSession().data?.user.id;
  return (
    <>
      <Button disabled={!userId} onClick={() => setOpen(true)}><Video aria-hidden />{t("recordTitle")}</Button>
      {open && userId && <Recording key={userId} userId={userId} orgId={orgId} close={() => setOpen(false)} />}
    </>
  );
}

function Recording({ orgId, userId, close }: { orgId: string; userId: string; close: () => void }) {
  const { t } = useLocale();
  const router = useRouter();
  const [microphone, setMicrophone] = React.useState(true);
  const [phase, setPhase] = React.useState<"idle" | "asking" | "recording">("idle");
  const [seconds, setSeconds] = React.useState(0);
  const [error, setError] = React.useState<"recordDenied" | "recordInvalid" | "recordMic" | "recordFailed" | null>(null);
  const [file, setFile] = React.useState<File>();
  const [notes, setNotes] = React.useState("");
  const cancel = React.useRef<() => void>(() => {});
  const stop = React.useRef<() => void>(() => {});
  const picker = React.useRef<HTMLInputElement>(null);
  const preview = React.useRef<HTMLVideoElement>(null);
  const available = typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;

  React.useEffect(() => () => cancel.current(), []);
  React.useEffect(() => {
    if (!preview.current || !file) return;
    const url = URL.createObjectURL(file);
    preview.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function choose(value?: File) {
    if (!value) return;
    if (!value.size || value.size > CHAT_UPLOAD_MAX_BYTES || !/\.(mp4|webm|mov)$/i.test(value.name)) {
      setError("recordInvalid");
      return;
    }
    setError(null);
    setFile(value);
  }

  async function start() {
    setPhase("asking");
    setSeconds(0);
    setError(null);
    const chunks: Blob[] = [];
    let size = 0;
    let disposed = false;
    let screen: MediaStream | undefined;
    let mic: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    let tick: number | undefined;
    let deadline: number | undefined;
    const release = () => {
      window.clearInterval(tick);
      window.clearTimeout(deadline);
      stopStream(screen);
      stopStream(mic);
    };
    cancel.current = () => {
      disposed = true;
      if (recorder?.state === "recording") recorder.stop();
      release();
    };
    const fail = (reason: "recordFailed" | "recordMic" | "recordDenied" | "recordInvalid") => {
      if (disposed) return;
      cancel.current();
      setPhase("idle");
      setError(reason);
    };
    try {
      screen = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 24 } }, audio: false,
      });
      if (disposed) return release();
      const track = screen.getVideoTracks()[0];
      if (!track || track.readyState === "ended") return fail("recordDenied");
      track.onended = () => recorder ? stop.current() : fail("recordDenied");
      if (microphone) {
        try {
          mic = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        } catch {
          return fail("recordMic");
        }
        if (disposed) return release();
        if (!mic.getAudioTracks().length) return fail("recordMic");
      }
      const stream = new MediaStream([track, ...mic?.getAudioTracks() ?? []]);
      const mimeType = ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) return fail("recordFailed");
      const current = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_000_000, audioBitsPerSecond: 96_000 });
      recorder = current;
      current.onerror = () => fail("recordFailed");
      current.ondataavailable = event => {
        if (disposed || !event.data.size) return;
        size += event.data.size;
        chunks.push(event.data);
        if (size >= stopBytes || performance.now() - started >= limit * 1000) stop.current();
      };
      current.onstop = () => {
        release();
        if (disposed) return;
        setPhase("idle");
        const type = mimeType.split(";")[0]!;
        if (!size) return fail("recordFailed");
        // Keep a late, oversized final chunk playable so the author can save and trim it.
        setFile(new File(chunks, "walkthrough." + type.slice(6), { type }));
        if (size > CHAT_UPLOAD_MAX_BYTES) setError("recordInvalid");
      };
      stop.current = () => {
        if (current.state === "recording") current.stop();
        release();
      };
      const started = performance.now();
      current.start(1000);
      setPhase("recording");
      tick = window.setInterval(() => setSeconds(Math.min(limit, Math.floor((performance.now() - started) / 1000))), 500);
      deadline = window.setTimeout(stop.current, limit * 1000);
    } catch {
      fail(screen ? "recordFailed" : "recordDenied");
    }
  }

  return (
    <Dialog open onOpenChange={(next, details) => {
      if (next) return;
      if ((file || phase === "recording") && (details.reason !== "close-press" || !window.confirm(t("recordConfirm")))) {
        details.cancel();
        return;
      }
      close();
    }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto max-sm:p-5 sm:max-w-[560px]">
      <DialogHeader>
        <DialogTitle>{t("recordTitle")}</DialogTitle>
        <DialogDescription>{t(file ? "recordReview" : "recordInfo")}</DialogDescription>
      </DialogHeader>
      {file ? <>
        <video ref={preview} controls playsInline preload="metadata" className="max-h-[38vh] w-full rounded-lg bg-black"
          onLoadedMetadata={event => {
            if (event.currentTarget.duration > 305 && Number.isFinite(event.currentTarget.duration)) {
              setError("recordInvalid");
            }
          }} />
        <p className="truncate text-sm text-muted-foreground">{file.name} · {file.size < 1024 ** 2 ? Math.ceil(file.size / 1024) + " KB" : (file.size / 1024 ** 2).toFixed(1) + " MB"}</p>
        <Textarea value={notes} maxLength={1200} onChange={event => setNotes(event.target.value)}
          aria-label={t("recordNotes")} placeholder={t("recordNotes")} />
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="outline" onClick={() => { setFile(undefined); setNotes(""); setError(null); }}>{t("recordDiscard")}</Button>
          {error === "recordInvalid" ? <Button variant="link" onClick={() => {
            if (!preview.current?.src) return;
            const link = document.createElement("a");
            link.download = file.name;
            link.href = preview.current.src;
            link.click();
          }}>{t("recordDownload")}</Button> :
          <Button onClick={() => router.push(stageChatFile({ orgId, userId, file, prompt: [t("recordPrompt"), notes.trim()].filter(Boolean).join("\n") }))}>
            {t("recordSend")}
          </Button>}
        </div>
      </> : phase === "idle" ? <>
        {available && <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={microphone} onChange={event => setMicrophone(event.target.checked)} />
          {t("recordAudio")}
        </label>}
        <div className="flex flex-wrap gap-3">
          {available && <Button onClick={start}><MonitorPlay aria-hidden />{t("recordStart")}</Button>}
          <input ref={picker} type="file" hidden accept=".mp4,.mov,.webm" onChange={event => {
            choose(event.target.files?.[0]);
            event.target.value = "";
          }} />
          <Button variant="outline" onClick={() => picker.current?.click()}><Upload aria-hidden />{t("recordUpload")}</Button>
        </div>
        {!available && <p className="text-sm">{t("recordUnsupported")}</p>}
      </> : phase === "asking" ? <p role="status">{t("recordWaiting")}</p> :
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2 font-mono text-sm tabular-nums">
            <span className="size-2 rounded-full bg-destructive" />{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} / 5:00
          </span>
          <Button onClick={() => stop.current()}><Square aria-hidden />{t("recordStop")}</Button>
        </div>}
      {error && <p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    </DialogContent>
    </Dialog>
  );
}
