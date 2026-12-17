"use client";

import * as React from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useLocale } from "@/lib/i18n";

/** What the link dialog is waiting for, with how long the code or link has left. */
export function LinkWaiting({ label, countdown }: { label: string; countdown: string | null }) {
  const { t } = useLocale();
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="size-1.5 rounded-full bg-success-dot" />
        {label}
      </span>
      {countdown ? (
        <>
          <span aria-hidden>·</span>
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
      <p className="text-[13px] text-muted-foreground">{hint}</p>
      <div className="flex items-stretch gap-2">
        {/* w-0 keeps a long value from widening the dialog: the box takes the free width and the value is cut. */}
        <code className="flex w-0 min-w-0 flex-1 items-center border border-border bg-muted/40 px-3 font-mono text-sm tracking-wide text-foreground select-all">
          <span className="truncate">{value}</span>
        </code>
        <Button type="button" variant="outline" size="icon" aria-label={copyLabel} onClick={() => void copy()}>
          {copied === "done" ? <Check className="size-4 text-success" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </Button>
      </div>
      <p aria-live="polite" className="min-h-4 text-xs text-muted-foreground">
        {copied === "done" ? copiedLabel : copied === "failed" ? failedLabel : null}
      </p>
    </div>
  );
}
