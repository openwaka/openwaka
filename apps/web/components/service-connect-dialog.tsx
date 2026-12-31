"use client";

import * as React from "react";
import { toast } from "sonner";

import { DialogShell, FormFailure, ServiceIcon, useNarrow } from "@/components/connector-shared";
import { Button } from "@/components/ui/button";
import { WakaMark } from "@/components/waka-mark";
import { fetchServiceSignIn, startServiceSignIn } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { platformSources, type IntegrationPlatform, type ServiceSource } from "@/lib/integration-platforms";

const POLL_MS = 3000;

type SignIn = { source: ServiceSource; sessionId: string; url: string; expiresAt: number };

/**
 * Connect a social or ad account of a platform, or sign in to one again. The sign-in page does not come back to Waka and
 * may cut its link to this window, so only the server says how it went.
 */
export function ServiceConnectDialog({ orgId, platform, reconnect, initialSource, onClose, onConnected }: {
  orgId: string;
  platform: IntegrationPlatform;
  initialSource?: ServiceSource;
  reconnect?: { source: ServiceSource; targetId: string; label: string };
  onClose: () => void;
  onConnected: () => void;
}) {
  const { t } = useLocale();
  const narrow = useNarrow();
  const sources = platformSources(platform);
  const [source, setSource] = React.useState<ServiceSource>(reconnect?.source ?? initialSource ?? sources[0]!);
  const [starting, setStarting] = React.useState(false);
  const [signIn, setSignIn] = React.useState<SignIn | null>(null);
  const { name } = platform;

  const [failure, setFailure] = React.useState<string | null>(null);
  const failed = (code: unknown) => setFailure(t(errorCopyKey(code)));
  const settle = React.useEffectEvent((connected: boolean, code = "oauth_incomplete") => {
    if (connected) {
      toast.success(t("connectorToastConnected", { name }));
      onConnected();
      return;
    }
    setSignIn(null);
    failed(code);
  });
  React.useEffect(() => {
    if (!signIn) return;
    let stopped = false;
    let timer = 0;
    const poll = async () => {
      const { status, body } = await fetchServiceSignIn(orgId, signIn.source, signIn.sessionId);
      if (stopped) return;
      if (status === 200 && body.state === "connected") settle(true);
      else if ((status === 200 && body.state === "failed") || status === 403 || status === 404 || Date.now() > signIn.expiresAt) settle(false, body.reason === "forbidden" ? "not_full_member" : undefined);
      else timer = window.setTimeout(poll, POLL_MS);
    };
    timer = window.setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [orgId, signIn]);

  const start = async () => {
    // Opened before the request, while the browser still counts it as part of the click.
    const popup = window.open("about:blank", "waka-service-sign-in", "popup,width=500,height=700");
    setFailure(null);
    setStarting(true);
    const { status, body } = await startServiceSignIn(orgId, source, { platform: platform[source]!, ...(reconnect && { reconnectId: reconnect.targetId }) });
    setStarting(false);
    const url = typeof body.authorizationUrl === "string" && body.authorizationUrl.startsWith("https://") ? body.authorizationUrl : null;
    if (status !== 200 || !url || typeof body.sessionId !== "string") {
      popup?.close();
      failed(status === 200 ? "invalid_response" : typeof body.error === "string" ? body.error : { status });
      return;
    }
    if (popup) {
      popup.opener = null;
      popup.location.href = url;
    }
    setSignIn({ source, sessionId: body.sessionId, url, expiresAt: Date.parse(String(body.expiresAt)) || Date.now() + 600_000 });
  };

  return (
    <DialogShell
      narrow={narrow}
      title={reconnect ? `${t("connectorReconnectAction")} · ${reconnect.label}` : t("connectorDialogConnect", { name })}
      description={signIn ? t("integrationConnectWaiting") : (
        <>
          {t("integrationConnectHint")}
          {platform[source] === "twitter" ? <span className="mt-2 block">{t("integrationConnectXAccess")}</span> : null}
        </>
      )}
      icon={<ServiceIcon name={name} url={platform.icon} className="size-11" />}
      onClose={onClose}
      body={signIn ? (
        <div className="space-y-4">
          <div role="status" aria-label={t("connectorOauthProgress", { name })} className="flex items-center justify-center gap-3 py-2">
            <WakaMark className="h-10 w-10 shrink-0" />
            <span aria-hidden className="text-muted-foreground">···</span>
            <ServiceIcon name={name} url={platform.icon} className="size-10" />
          </div>
          <p className="text-center text-2sm">
            <a href={signIn.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{t("connectorAuthorizeHint")}</a>
          </p>
        </div>
      ) : <>{reconnect || sources.length < 2 ? null : (
        <fieldset className="space-y-3 text-left">
          <legend className="sr-only">{t("integrationConnectKind")}</legend>
          {sources.map((each) => (
            <label key={each} className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 has-checked:border-primary">
              <input type="radio" name="service-source" value={each} checked={source === each} onChange={() => setSource(each)} className="mt-1 accent-primary" />
              <span className="space-y-1">
                <span className="block text-sm font-medium">{t(each === "social" ? "integrationKindSocial" : "integrationKindAds")}</span>
                <span className="block text-2sm text-muted-foreground">{t(each === "social" ? "integrationSocialDesc" : "integrationAdsDesc")}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}{failure ? <FormFailure title={t("connectorErrorConnect", { name })} reason={failure} /> : null}</>}
      footer={signIn ? (
        <Button type="button" variant="outline" onClick={onClose}>{t("connectorDismiss")}</Button>
      ) : (
        <>
          <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
          <Button type="button" disabled={starting} onClick={() => void start()}>{t("connectorAuthorizeAction", { name })}</Button>
        </>
      )}
    />
  );
}
