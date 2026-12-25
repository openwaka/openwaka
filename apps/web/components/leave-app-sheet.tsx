"use client";

import { PhoneSheet, sheetRowClass } from "@/components/phone-sheet";
import { hostApp, leaveAppHref, ownBrowser } from "@/lib/in-app-browser";
import { useCopy } from "@/lib/use-copy";

/** `title` and `inside` name the browser as {browser} and the app as {app}. */
export type LeaveAppCopy = { title: string; inside: string; insideOther: string; back?: string; copy: string; copied: string; close: string };

/** Sends the person from an app's browser, where Google signs nobody in, on to `url` in the phone's own browser. */
export function LeaveAppSheet({ open, onClose, url, userAgent, copy }: {
  open: boolean;
  onClose: () => void;
  url: string;
  userAgent: string;
  copy: LeaveAppCopy;
}) {
  const { copied, copy: copyText } = useCopy();
  const app = hostApp(userAgent);
  const title = copy.title.replace("{browser}", ownBrowser(userAgent) ?? "Safari");
  return (
    <PhoneSheet open={open} onClose={onClose} title={title} close={copy.close}>
      <p className="max-w-[30ch] pl-2 text-md text-muted-foreground">{app ? copy.inside.replace("{app}", app) : copy.insideOther}</p>
      <div className="mt-4 space-y-2">
        {/* A script may not open another app's address, so this has to be a link that the person presses. */}
        <a href={leaveAppHref(url, userAgent)} className={sheetRowClass(true)}>
          {title}
          {copy.back ? <span className="text-sm font-normal">{copy.back}</span> : null}
        </a>
        <button type="button" onClick={() => void copyText(url, "url")} className={sheetRowClass()}>
          <span aria-live="polite">{copied ? copy.copied : copy.copy}</span>
        </button>
      </div>
    </PhoneSheet>
  );
}
