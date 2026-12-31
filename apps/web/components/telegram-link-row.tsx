"use client";

import * as React from "react";

import { ChannelConnectButton, ChannelRow, type ChannelState } from "@/components/channel-card";
import { ChatAppDialog } from "@/components/chat-app-dialog";
import { CopyField, LinkOpen, LinkPreparing } from "@/components/chat-link-parts";
import { Button } from "@/components/ui/button";
import { readTelegramLink, startTelegramLink } from "@/lib/api/real-client";
import { connectedOn, qrCountdown } from "@/lib/channel-view";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { parseTelegramLink, parseTelegramStatus, type TelegramLink, type TelegramLinkStatus } from "@waka/protocol/telegram-link-view";

const POLL_MS = 2_500;

function errorOf(result: { status: number; body: Record<string, unknown> }) {
  return result.status === 200 ? "invalid_response" : typeof result.body.error === "string" ? result.body.error : "telegram_unavailable";
}

/**
 * Telegram on Chat apps, for a deployment with a bot token: the member connects, opens or manages their own chat.
 * Connect and Manage open the same dialog; `openOnLoad` opens it at once (Chat apps with `?connect=telegram`).
 */
export function TelegramLinkRow({ orgId, openOnLoad = false, onStart }: { orgId: string; openOnLoad?: boolean; onStart?(): void }) {
  const { locale } = useLocale();
  const [status, setStatus] = React.useState<TelegramLinkStatus>();
  const [error, setError] = React.useState<string | null>(null);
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

  const state: ChannelState = status?.linked
    ? { is: "connected", detail: connectedOn(status.linkedAt, locale), openUrl: status.openUrl, manage: () => setDialogOpen(true) }
    : status
      ? { is: "disconnected", connect: <ChannelConnectButton onClick={() => { onStart?.(); setDialogOpen(true); }} /> }
      : error
        ? { is: "error", error: errorCopyKey(error), onRetry: () => { setError(null); setAttempt((value) => value + 1); } }
        : { is: "loading" };

  return (
    <>
      <ChannelRow id="telegram" state={state} />
      {dialogOpen ? <TelegramLinkDialog orgId={orgId} known={status} onStatus={setStatus} onClose={() => setDialogOpen(false)} /> : null}
    </>
  );
}

/**
 * Issues one link on open (or on "Get a new link"), then polls the status every few seconds and on window focus until
 * the member taps Start. The start code cannot be typed, so the link is shown as a button, a QR code for a phone with
 * Telegram, and a link to copy to another device.
 */
function TelegramLinkDialog({ orgId, known, onStatus, onClose }: {
  orgId: string;
  /** What the row already read, so a connected chat shows at once. */
  known?: TelegramLinkStatus;
  onStatus(status: TelegramLinkStatus): void;
  onClose(): void;
}) {
  const { t } = useLocale();
  const [status, setStatus] = React.useState(known);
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
    <ChatAppDialog
      id="telegram"
      orgId={orgId}
      error={error}
      connected={status?.linked ? { hint: t("telegramLinkedHint") } : null}
      disconnectHint={t("telegramDisconnectHint")}
      onDisconnected={() => {
        if (status) onStatus({ ...status, linked: false, linkedAt: null, openUrl: null });
        onClose();
      }}
      onClose={onClose}
    >
      {issued && !expired ? (
        <div className="min-w-0 space-y-4">
          <p className="text-sm text-muted-foreground">{t("telegramLinkHint")}</p>
          <LinkOpen href={issued.link} label={t("telegramOpen")} newTab qrImage={issued.qrImage} qrAlt={t("telegramQrAlt")}
            waiting={t("telegramWaiting")} countdown={countdown} />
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
        <div className="grid min-h-110"><LinkPreparing label={t("telegramPreparing")} /></div>
      )}
    </ChatAppDialog>
  );
}
