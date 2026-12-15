"use client";

import { useRef } from "react";
import { Play, X } from "lucide-react";

export function LaunchFilm({ label, close }: { label: string; close: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const player = useRef<HTMLVideoElement>(null);

  function watch() {
    dialog.current?.showModal();
    const video = player.current;
    if (!video) return;
    if (!video.src) video.src = "/editorial/launch.mp4";
    void video.play().catch(() => {
      // Browsers that block playback still expose the native player controls.
    });
  }

  return (
    <>
      <button type="button" className="watch-film" aria-haspopup="dialog" onClick={watch}>
        <Play aria-hidden fill="currentColor" /> {label} <span>1:02</span>
      </button>
      <dialog ref={dialog} className="film-dialog" aria-label={label}
        onClose={() => player.current?.pause()}
        onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <button type="button" aria-label={close} onClick={() => dialog.current?.close()}><X /></button>
        <video ref={player} aria-label={label} playsInline controls preload="none" />
      </dialog>
    </>
  );
}
