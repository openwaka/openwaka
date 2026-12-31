"use client";

import * as React from "react";

import { ChannelConnectButton, ChannelRow, type ChannelState } from "@/components/channel-card";
import { ChatAppDialog } from "@/components/chat-app-dialog";
import { CopyField, LinkOpen, LinkPreparing, LinkWaiting } from "@/components/chat-link-parts";
import { Button } from "@/components/ui/button";
import { readImessageLink, startImessageLink } from "@/lib/api/real-client";
import { qrCountdown } from "@/lib/channel-view";
import { errorCopyKey } from "@/lib/error-copy";
import { parseImessageLinkCode, parseImessageStatus, type ImessageLinkCode, type ImessageLinkStatus } from "@waka/protocol/imessage-link-view";
import { useLocale } from "@/lib/i18n";

const POLL_MS = 2_500;

/**
 * iMessage on Chat apps, for a deployment with iMessage set up: the member connects, opens or manages their own chat.
 * It reads its own status; the dialog issues the code and polls until Waka confirms the link. `openOnLoad` opens the
 * dialog at once (Chat apps with `?connect=imessage`).
 */
export function ImessageLinkRow({ orgId, openOnLoad = false, onStart }: { orgId: string; openOnLoad?: boolean; onStart?(): void }) {
  const [status, setStatus] = React.useState<ImessageLinkStatus>();
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(openOnLoad);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    void readImessageLink(orgId).then((result) => {
      if (cancelled) return;
      if (result.status === 200) {
        setStatus(parseImessageStatus(result.body));
        setLoadError(null);
      } else {
        setLoadError(typeof result.body.error === "string" ? result.body.error : "imessage_unavailable");
      }
    });
    return () => { cancelled = true; };
  }, [orgId, attempt]);

  const state: ChannelState = status?.linked
    ? { is: "connected", detail: status.handle ?? undefined, openUrl: status.openUrl, manage: () => setDialogOpen(true) }
    : status
      ? { is: "disconnected", connect: <ChannelConnectButton onClick={() => { onStart?.(); setDialogOpen(true); }} /> }
      : loadError
        ? { is: "error", error: errorCopyKey(loadError), onRetry: () => { setLoadError(null); setAttempt((value) => value + 1); } }
        : { is: "loading" };

  return (
    <>
      <ChannelRow id="imessage" state={state} />
      {dialogOpen ? <ImessageLinkDialog orgId={orgId} known={status} onStatus={setStatus} onClose={() => setDialogOpen(false)} /> : null}
    </>
  );
}

/**
 * Issues one code on open (or on "Get a new code"), then polls the status every few seconds and on window focus until
 * the link lands. The code is shown three ways: an sms: button, a QR code for a phone, and the code and line to type.
 * Without a number (the admin hands it out) only the code is shown.
 */
function ImessageLinkDialog({ orgId, known, onStatus, onClose }: {
  orgId: string;
  /** What the row already read, so a connected chat shows at once. */
  known?: ImessageLinkStatus;
  onStatus(status: ImessageLinkStatus): void;
  onClose(): void;
}) {
  const { t } = useLocale();
  const [status, setStatus] = React.useState(known);
  const [prepared, setPrepared] = React.useState<ImessageLinkCode | null>(null);
  const [issueError, setIssueError] = React.useState<string | null>(null);
  const [readError, setReadError] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(Date.now);
  const [attempt, setAttempt] = React.useState(0);
  const reportStatus = React.useEffectEvent((next: ImessageLinkStatus) => onStatus(next));
  const closeAfterRemoval = React.useEffectEvent((next: ImessageLinkStatus) => {
    onStatus(next);
    onClose();
  });

  // Each open or explicit retry reads the link first, then issues at most one code. The next read is scheduled
  // after issuance so an older poll cannot expire the new code.
  React.useEffect(() => {
    let cancelled = false;
    let mayIssue = true;
    let wasLinked: boolean | undefined;
    let polling = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      if (polling) return;
      polling = true;
      clearTimeout(timer);
      try {
        const result = await readImessageLink(orgId);
        if (cancelled) return;
        if (result.status !== 200) {
          setReadError(typeof result.body.error === "string" ? result.body.error : "imessage_unavailable");
          return;
        }
        setReadError(null);
        const next = parseImessageStatus(result.body);
        // A removal in this or another tab ends the dialog. Only a new open or retry may issue a code.
        if (wasLinked && !next.linked) {
          closeAfterRemoval(next);
          return;
        }
        setStatus(next);
        if (next.linked) {
          setPrepared(null);
          setIssueError(null);
          if (wasLinked !== true) reportStatus(next);
        } else if (next.available && mayIssue) {
          const issued = await startImessageLink(orgId);
          if (cancelled) return;
          const code = issued.status === 200 ? parseImessageLinkCode(issued.body) : null;
          if (code) {
            setPrepared(code);
            setStatus({ ...next, pendingUntil: code.expiresAt });
            setNow(Date.now());
          } else {
            setIssueError(issued.status === 200 ? "invalid_response" : typeof issued.body.error === "string" ? issued.body.error : "imessage_unavailable");
          }
        }
        if (next.linked || next.available) mayIssue = false;
        wasLinked = next.linked;
      } finally {
        polling = false;
        if (!cancelled) timer = setTimeout(() => void poll(), POLL_MS);
      }
    }

    // Coming back from Messages on the same computer usually means the code was just sent.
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
    if (!prepared) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [prepared]);

  const retry = () => {
    setPrepared(null);
    setReadError(null);
    setIssueError(null);
    setAttempt((value) => value + 1);
  };

  // Another tab may have issued a newer code, which replaces this one on the server.
  const expired = Boolean(prepared && (Date.parse(prepared.expiresAt) <= now || status?.pendingUntil !== prepared.expiresAt));
  const countdown = prepared && !expired ? qrCountdown(prepared.expiresAt, now) : null;
  const activeError = issueError ?? readError;
  const unavailable = status?.available === false && !status.linked;
  const preparing = !prepared && !activeError && !unavailable;

  return (
    <ChatAppDialog
      id="imessage"
      orgId={orgId}
      error={unavailable ? null : activeError}
      connected={status?.linked ? { detail: status.handle ?? undefined, hint: t("imessageLinkedHint") } : null}
      disconnectHint={t("imessageUnlinkHint")}
      onDisconnected={() => {
        if (status) onStatus({ ...status, linked: false, handle: null, openUrl: null });
        onClose();
      }}
      onClose={onClose}
    >
      {unavailable ? (
        <p className="text-sm">{t("imessageUnavailable")}</p>
      ) : preparing ? (
        // As tall as the button and the code that follow, so that the dialog does not grow when they come.
        <div className="grid min-h-122"><LinkPreparing label={t("imessagePreparing")} /></div>
      ) : prepared && !expired ? (
        <div className="space-y-4">
          {"link" in prepared ? (
            <>
              <p className="text-sm text-muted-foreground">{t("imessageLinkHint")}</p>
              {/* An sms: link: the system opens Messages (or the SMS app) with the code typed in. */}
              <LinkOpen href={prepared.link} label={t("imessageOpen")} newTab={false} qrImage={prepared.qrImage} qrAlt={t("imessageQrAlt")}
                waiting={t("imessageWaiting")} countdown={countdown} />
              <ManualCode code={prepared.code} hint={t("imessageManualHint", { number: prepared.phoneNumber })} />
            </>
          ) : (
            <>
              <ManualCode code={prepared.code} hint={t("imessageAdminNumberHint")} />
              <LinkWaiting label={t("imessageWaiting")} countdown={countdown} />
            </>
          )}
          <p className="text-sm text-muted-foreground">{t("imessageConfirmHint")}</p>
        </div>
      ) : prepared ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("imessageCodeExpired")}</p>
          <Button type="button" size="lg" className="w-full" onClick={retry}>{t("imessageNewCode")}</Button>
        </div>
      ) : (
        <Button type="button" variant="outline" className="w-full" onClick={retry}>{t("retry")}</Button>
      )}
    </ChatAppDialog>
  );
}

/** The code in a box with a copy button, under where to text it, for people who type it by hand. */
function ManualCode({ code, hint }: { code: string; hint: string }) {
  const { t } = useLocale();
  return <CopyField value={code} hint={hint} copyLabel={t("imessageCopyCode")} copiedLabel={t("imessageCodeCopied")} failedLabel={t("imessageCopyFailed")} />;
}
