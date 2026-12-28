"use client";

import * as React from "react";
import { Check, Copy, ExternalLink, Loader2 } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { useLocale } from "@/lib/i18n";

/** Shown while the server issues the code or link. */
export function LinkPreparing({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-muted/40 px-4 py-8 text-sm text-muted-foreground">
      <Loader2 className="size-5 animate-spin text-foreground/70" aria-hidden />
      <span>{label}</span>
    </div>
  );
}

/** The two ways into the app: a button for this device, and a QR code for a phone with what the dialog waits for. */
export function LinkOpen({ href, label, newTab, qrImage, qrAlt, waiting, countdown }: {
  href: string;
  label: string;
  newTab: boolean;
  qrImage: string;
  qrAlt: string;
  waiting: string;
  countdown: string | null;
}) {
  return (
    <>
      <a className={buttonVariants({ size: "lg", className: "w-full" })} href={href} {...(newTab && { target: "_blank", rel: "noopener noreferrer" })}>
        {label}
        <ExternalLink className="size-4" aria-hidden />
      </a>
      <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-muted/30 p-4">
        {/* It opens a chat with Waka; it is not a device-login QR code. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={qrImage} width={184} height={184} alt={qrAlt} className="rounded-lg border border-border bg-white p-2" />
        <LinkWaiting label={waiting} countdown={countdown} />
      </div>
    </>
  );
}

/** What the link dialog is waiting for, with how long the code or link has left. */
export function LinkWaiting({ label, countdown }: { label: string; countdown: string | null }) {
  const { t } = useLocale();
  return (
    <p className="flex flex-col items-center justify-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:flex-row">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="size-1.5 rounded-full bg-success-dot" />
        {label}
      </span>
      {countdown ? (
        <>
          <span aria-hidden className="max-sm:hidden">·</span>
          <span className="tabular-nums">{t("botsQrCountdown", { time: countdown })}</span>
        </>
      ) : null}
    </p>
  );
}

/** A value in a box with a copy button, under a line that says what to do with it. */
export function CopyField({ value, hint, copyLabel, copiedLabel, failedLabel }: {
  value: string;
  hint: string;
  copyLabel: string;
  copiedLabel: string;
  failedLabel: string;
}) {
  const [copied, setCopied] = React.useState<"done" | "failed" | null>(null);

  React.useEffect(() => {
    if (copied !== "done") return;
    const timer = setTimeout(() => setCopied(null), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("done");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <div className="space-y-1.5">
      <p className="text-2sm text-muted-foreground">{hint}</p>
      <div className="flex items-stretch gap-2">
        {/* w-0 keeps a long value from widening the dialog: the box takes the free width and the value is cut. */}
        <code className="flex w-0 min-w-0 flex-1 items-center rounded-md border border-border bg-muted/40 px-3 font-mono text-sm tracking-wide text-foreground select-all">
          <span className="truncate">{value}</span>
        </code>
        <Button type="button" variant="outline" size="icon" aria-label={copyLabel} onClick={() => void copy()}>
          {copied === "done" ? <Check className="size-4 text-success" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </Button>
      </div>
      {/* The check mark shows success. The words are for screen readers, and for everyone when copying failed. */}
      <p aria-live="polite" className={copied === "failed" ? "text-xs text-muted-foreground" : "sr-only"}>
        {copied === "done" ? copiedLabel : copied === "failed" ? failedLabel : null}
      </p>
    </div>
  );
}
