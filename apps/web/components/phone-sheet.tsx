"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { cn } from "cn";

/** One choice of a sheet, as wide as the sheet. The one that most people want is `primary`. */
export const sheetRowClass = (primary = false) => cn(
  "flex min-h-16 w-full cursor-pointer flex-col justify-center rounded-2xl px-4 text-left text-lg font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default aria-disabled:cursor-default",
  primary ? "bg-primary text-primary-foreground hover:bg-primary-hover" : "bg-muted text-foreground hover:bg-accent",
);

/**
 * Comes up from the bottom of a phone, and sits in the middle of a wider screen. Public pages use it too, so it takes its
 * copy and keeps to a native dialog.
 */
export function PhoneSheet({ open, title, close, onClose, children }: {
  open: boolean;
  title: string;
  /** The label of the button that closes it. */
  close: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return dialog.current?.close();
    dialog.current?.showModal();
    // Not the close button, which a page that opens with a sheet would show in focus.
    dialog.current?.focus();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      aria-label={title}
      // Not when the page closed it itself, for example to open another one.
      onClose={() => { if (open) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="fixed inset-x-2 top-auto bottom-[max(8px,env(safe-area-inset-bottom))] mx-auto max-h-[calc(100svh-64px)] w-auto max-w-[440px] flex-col rounded-[28px] bg-popover p-4 text-popover-foreground shadow-overlay outline-hidden backdrop:bg-black/40 open:flex open:animate-in open:slide-in-from-bottom-4 motion-reduce:animate-none sm:inset-y-0 sm:my-auto sm:h-fit"
    >
      <div className="flex items-start justify-between gap-3 pl-2">
        <h2 className="pt-2 text-lg font-semibold tracking-tight text-balance">{title}</h2>
        <button type="button" aria-label={close} onClick={() => dialog.current?.close()} className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-muted transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <X aria-hidden className="size-5" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
