"use client";

import * as React from "react";
import { ExternalLink, Loader2 } from "lucide-react";

import { ChannelLogo } from "@/components/brand-icons";
import { ChannelCard, ChannelConnected, ChannelOpenLink } from "@/components/channel-card";
import { CopyField, LinkWaiting } from "@/components/chat-link-parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { readTelegramLink, startTelegramLink, unbindOrgChannel } from "@/lib/api/real-client";
import { qrCountdown } from "@/lib/channel-view";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { parseTelegramLink, parseTelegramStatus, type TelegramLink, type TelegramLinkStatus } from "@/lib/telegram-link-view";

const POLL_MS = 2_500;

function errorOf(result: { status: number; body: Record<string, unknown> }) {
  return result.status === 200 ? "invalid_response" : typeof result.body.error === "string" ? result.body.error : "telegram_unavailable";
}

/**
 * The Telegram card on Chat apps, for a deployment with a bot token: the member links, opens or unlinks their own chat.
 * Link opens a dialog with the bot link; `openOnLoad` opens it at once (Chat apps with `?connect=telegram`).
 */
export function TelegramLinkRow({ orgId, openOnLoad = false, onStart }: { orgId: string; openOnLoad?: boolean; onStart?(): void }) {
  const { t } = useLocale();
  const [status, setStatus] = React.useState<TelegramLinkStatus>();
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [dialogOpen, setDialogOpen] = React.useState(openOnLoad);

  React.useEffect(() => {
    let cancelled = false;
    void readTelegramLink(orgId).then((result) => {
      if (cancelled) return;
      if (result.status === 200) {
        setStatus(parseTelegramStatus(result.body));
        setError(null);
      } else {
        setError(errorOf(result));
      }
    });
    return () => { cancelled = true; };
  }, [orgId, attempt]);

  async function unlink() {
    setBusy(true);
    setError(null);
    const result = await unbindOrgChannel(orgId, "telegram");
    setBusy(false);
    if (result.status === 200) setStatus((previous) => previous && { ...previous, linked: false, openUrl: null });
    else setError(errorOf(result));
  }

  const action = status?.linked ? (
    <>
      {status.openUrl ? <ChannelOpenLink href={status.openUrl} /> : null}
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void unlink()}>{t("telegramUnlink")}</Button>
    </>
  ) : status ? (
    <Button variant="outline" size="sm" onClick={() => { onStart?.(); setDialogOpen(true); }}>{t("telegramLink")}</Button>
  ) : error ? (
    <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>{t("telegramRetry")}</Button>
  ) : null;

  return (
    <>
      <ChannelCard
        id="telegram"
        action={action}
        status={
          <>
            {!status && !error ? (
              <Skeleton className="h-3 w-24" />
            ) : status?.linked ? (
              <ChannelConnected label={t("telegramLinked")} />
            ) : status ? (
              <p>{t("botsPhaseNotBound")}</p>
            ) : null}
            {error ? <p role="alert">{t(errorCopyKey(error))}</p> : null}
          </>
        }
      />
      {dialogOpen ? <TelegramLinkDialog orgId={orgId} onStatus={setStatus} onClose={() => setDialogOpen(false)} /> : null}
    </>
  );
}

/**
 * Issues one link on open (or on "Get a new link"), then polls the status every few seconds and on window focus until
 * the member taps Start. The start code cannot be typed, so the link is shown as a button, a QR code for a phone with
 * Telegram, and a link to copy to another device.
 */
function TelegramLinkDialog({ orgId, onStatus, onClose }: { orgId: string; onStatus(status: TelegramLinkStatus): void; onClose(): void }) {
  const { t } = useLocale();
  const [status, setStatus] = React.useState<TelegramLinkStatus | null>(null);
  const [issued, setIssued] = React.useState<TelegramLink | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(Date.now);
  const [attempt, setAttempt] = React.useState(0);
  const reportStatus = React.useEffectEvent((next: TelegramLinkStatus) => onStatus(next));

  // Each open or explicit retry reads the status first, then issues at most one link, and polls until linked.
  React.useEffect(() => {
    let cancelled = false;
    let mayIssue = true;
    let done = false;
    let polling = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      if (polling || done) return;
      polling = true;
      clearTimeout(timer);
      try {
        const result = await readTelegramLink(orgId);
        if (cancelled) return;
        if (result.status !== 200) {
          setError(errorOf(result));
          return;
        }
        const next = parseTelegramStatus(result.body);
        setStatus(next);
        if (next.linked) {
          done = true;
          setIssued(null);
          setError(null);
          reportStatus(next);
          return;
        }
        setError(null);
        if (!mayIssue) return;
        mayIssue = false;
        const started = await startTelegramLink(orgId);
        if (cancelled) return;
        const link = started.status === 200 ? parseTelegramLink(started.body) : null;
        if (link) {
          setIssued(link);
          setStatus({ ...next, pendingUntil: link.expiresAt });
          setNow(Date.now());
        } else {
          done = true;
          setError(errorOf(started));
        }
      } finally {
        polling = false;
        if (!cancelled && !done) timer = setTimeout(() => void poll(), POLL_MS);
      }
    }

    // Coming back from Telegram on the same computer usually means Start was just tapped.
    const onFocus = () => void poll();
    window.addEventListener("focus", onFocus);
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [orgId, attempt]);

  React.useEffect(() => {
    if (!issued) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [issued]);

  const retry = () => {
    setIssued(null);
    setError(null);
    setAttempt((value) => value + 1);
  };

  // Another tab may have issued a newer link, which replaces this one on the server.
  const expired = Boolean(issued && (Date.parse(issued.expiresAt) <= now || status?.pendingUntil !== issued.expiresAt));
  const countdown = issued && !expired ? qrCountdown(issued.expiresAt, now) : null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-3">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center border border-border bg-card">
              <ChannelLogo id="telegram" className="size-6" />
            </span>
            Telegram
          </DialogTitle>
        </DialogHeader>

        {error ? (
          <div role="alert" className="border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive">
            {t(errorCopyKey(error))}
          </div>
        ) : null}

        {status?.linked ? (
          <div className="space-y-3">
            <ChannelConnected label={t("telegramLinked")} />
            <p className="text-sm text-muted-foreground">{t("telegramLinkedHint")}</p>
          </div>
        ) : issued && !expired ? (
          <div className="min-w-0 space-y-4">
            <p className="text-sm text-muted-foreground">{t("telegramLinkHint")}</p>
            <a className={buttonVariants({ size: "lg", className: "w-full" })} href={issued.link} target="_blank" rel="noopener noreferrer">
              {t("telegramOpen")}
              <ExternalLink className="size-4" aria-hidden />
            </a>
            <div className="flex flex-col items-center gap-2.5 border border-border bg-muted/30 px-4 py-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={issued.qrImage} width={184} height={184} alt={t("telegramQrAlt")} className="border border-border bg-white p-2.5" />
              <LinkWaiting label={t("telegramWaiting")} countdown={countdown} />
            </div>
            <CopyField
              value={issued.link}
              hint={t("telegramCopyHint")}
              copyLabel={t("telegramCopyLink")}
              copiedLabel={t("telegramLinkCopied")}
              failedLabel={t("telegramCopyFailed")}
            />
          </div>
        ) : issued ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{t("telegramLinkExpired")}</p>
            <Button type="button" size="lg" className="w-full" onClick={retry}>{t("telegramNewLink")}</Button>
          </div>
        ) : error ? (
          <Button type="button" variant="outline" className="w-full" onClick={retry}>{t("retry")}</Button>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2.5 border border-border bg-muted/40 px-4 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-5 animate-spin text-foreground/70" aria-hidden />
            <span>{t("telegramPreparing")}</span>
          </div>
        )}

        <DialogFooter>
          {status?.linked && status.openUrl ? <ChannelOpenLink href={status.openUrl} /> : null}
          <Button type="button" variant="outline" onClick={onClose}>{t("close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
