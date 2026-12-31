"use client";

import * as React from "react";

import { ChatAppDialog } from "@/components/chat-app-dialog";
import { LinkOpen, LinkPreparing } from "@/components/chat-link-parts";
import { Button } from "@/components/ui/button";
import { readWhatsappLink, startWhatsappLink } from "@/lib/api/real-client";
import { qrCountdown } from "@/lib/channel-view";
import { useLocale } from "@/lib/i18n";
import { useDemo } from "@/lib/state";

type Status = {
  aiChatAvailable: boolean | null;
  blockedCountries: string[];
  linked: boolean;
  available: boolean;
  pendingUntil: string | null;
};

type PreparedLink = {
  link: string;
  qrImage: string;
  expiresAt: string;
};

/** Which numbers WhatsApp delivers no replies to at the moment, and what to use instead. */
export function CountriesBlocked({ countries }: { countries: string[] }) {
  const { locale, t } = useLocale();
  const names = new Intl.DisplayNames(locale, { type: "region" });
  return t("whatsappCountriesBlocked", { countries: new Intl.ListFormat(locale).format(countries.map((country) => names.of(country) ?? country)) });
}

/** `linked`: the row already shows WhatsApp as connected, so the dialog does too while it reads the details. */
export function WhatsappLinkDialog({ orgId, linked, onClose, showRegions, configured }: {
  orgId: string; linked: boolean; onClose(): void; showRegions: boolean; configured: boolean;
}) {
  const { t } = useLocale();
  const { refreshChannels } = useDemo();
  const [status, setStatus] = React.useState<Status | null>(null);
  const [prepared, setPrepared] = React.useState<PreparedLink | null>(null);
  const [issueError, setIssueError] = React.useState<string | null>(null);
  const [readError, setReadError] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(Date.now);

  const [attempt, setAttempt] = React.useState(0);
  const onBindingChanged = React.useEffectEvent(() => refreshChannels());
  const onBindingRemoved = React.useEffectEvent(() => {
    refreshChannels();
    onClose();
  });

  // Each open or explicit retry reads the binding first, then issues at most one link.
  // Schedule the next read after issuance so an older poll cannot expire the new link.
  React.useEffect(() => {
    if (!configured) return;
    let cancelled = false;
    let mayIssue = true;
    let wasLinked: boolean | undefined;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      const result = await readWhatsappLink(orgId);
      if (cancelled) return;
      if (result.status !== 200) {
        setReadError(typeof result.body.error === "string" ? result.body.error : "whatsapp_unavailable");
      } else {
        setReadError(null);
        const body = result.body;
        const next: Status = {
          aiChatAvailable: typeof body.aiChatAvailable === "boolean" ? body.aiChatAvailable : null,
          blockedCountries: Array.isArray(body.blockedCountries) ? body.blockedCountries : [],
          linked: body.linked === true,
          available: body.available === true,
          pendingUntil: typeof body.pendingUntil === "string" ? body.pendingUntil : null,
        };
        // A removal in this or another tab ends the session. Only a new open or retry may issue a link.
        if (wasLinked && !next.linked) {
          onBindingRemoved();
          return;
        }
        setStatus(next);
        if (next.linked) {
          setPrepared(null);
          if (wasLinked === false) {
            setIssueError(null);
            onBindingChanged();
          }
        } else if (next.available && mayIssue) {
          const issued = await startWhatsappLink(orgId);
          if (cancelled) return;
          const { link, qrImage, expiresAt, error } = issued.body;
          if (issued.status === 200 && typeof link === "string" && typeof qrImage === "string" && typeof expiresAt === "string") {
            setPrepared({ link, qrImage, expiresAt });
            setStatus({ ...next, pendingUntil: expiresAt });
            setNow(Date.now());
            onBindingChanged();
          } else {
            setIssueError(typeof error === "string" ? error : "whatsapp_unavailable");
          }
        }
        if (next.linked || next.available) mayIssue = false;
        wasLinked = next.linked;
      }
      timer = setTimeout(() => void poll(), 2_000);
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [orgId, attempt, configured]);

  const retry = () => {
    setPrepared(null);
    setReadError(null);
    setIssueError(null);
    setAttempt(value => value + 1);
  };

  React.useEffect(() => {
    if (!prepared) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [prepared]);

  const expired = Boolean(prepared && (Date.parse(prepared.expiresAt) <= now || status?.pendingUntil !== prepared.expiresAt));
  const countdown = prepared && !expired ? qrCountdown(prepared.expiresAt, now) : null;
  const activeError = issueError ?? readError;
  const preparing = !prepared && !activeError;
  const unavailable = !configured || status?.available === false;
  const connected = !unavailable && (status?.linked ?? linked);
  const blocked = status?.blockedCountries.length ? <CountriesBlocked countries={status.blockedCountries} /> : null;

  return (
    <ChatAppDialog
      id="whatsapp"
      orgId={orgId}
      error={unavailable ? null : activeError}
      connected={connected
        ? { hint: status?.aiChatAvailable === false ? t("whatsappMarketUnavailable") : blocked ?? t("whatsappLinkedHint") }
        : null}
      disconnectHint={t("whatsappUnlinkHint")}
      note={unavailable ? null : (
        <>
          {blocked && !connected ? <p role="status" className="text-sm">{blocked}</p> : null}
          {showRegions ? (
            <details>
              <summary className="w-fit cursor-pointer text-2sm text-muted-foreground hover:text-foreground">
                {t("whatsappRegionsSummary")}
              </summary>
              <p className="mt-1 text-2sm leading-relaxed text-muted-foreground">{t("whatsappEntryRegions")}</p>
            </details>
          ) : null}
        </>
      )}
      onDisconnected={() => {
        refreshChannels();
        onClose();
      }}
      onClose={onClose}
    >
      {unavailable ? (
        <p className="text-sm">{t("whatsappNotSetUp")}</p>
      ) : preparing ? (
        // As tall as the button and the code that follow, so that the dialog does not grow when they come.
        <div className="grid min-h-94 sm:min-h-90"><LinkPreparing label={t("whatsappPreparing")} /></div>
      ) : prepared && !expired ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("whatsappLinkHint")}</p>
          <LinkOpen href={prepared.link} label={t("whatsappOpen")} newTab qrImage={prepared.qrImage} qrAlt={t("whatsappQrAlt")}
            waiting={t("whatsappWaiting")} countdown={countdown} />
        </div>
      ) : prepared ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("whatsappCodeExpired")}</p>
          <Button type="button" size="lg" className="w-full" onClick={retry}>{t("whatsappNewCode")}</Button>
        </div>
      ) : (
        <Button type="button" variant="outline" className="w-full" onClick={retry}>{t("retry")}</Button>
      )}
    </ChatAppDialog>
  );
}
