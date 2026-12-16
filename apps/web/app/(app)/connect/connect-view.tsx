"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ArrowRight, Check, CircleAlert, Clock, Link2, Link2Off, LoaderCircle, ShieldCheck } from "lucide-react";

import { AuthShell, authButtonClass } from "@/components/auth-shell";
import { ChannelLogo, type BrandChannelId } from "@/components/brand-icons";
import { ServiceIcon } from "@/components/connector-shared";
import { WakaMark } from "@/components/waka-mark";
import { cn } from "cn";

import { Button, buttonVariants } from "@/components/ui/button";
import type { ChatConnectMode } from "@/lib/connector-connect-mode";
import { useLocale, type TranslationKey } from "@/lib/i18n";

export type ConnectRequest = {
  token: string;
  scope: "personal" | "team";
  memberName: string;
  orgName: string;
  serviceName: string;
  iconUrl: string | null;
  account: string | null;
  usable: { id: string; label: string }[];
  mode: ChatConnectMode;
  adminRequired: boolean;
  signInRequired?: boolean;
  signedInAsOther?: boolean;
};

/** Side padding of the panel's sections. On a phone the panel runs edge to edge. */
const SECTION = "px-8 max-sm:px-5";

/** One white panel split by 1px rules; the layout's only frame. */
function Panel({ children }: { children: React.ReactNode }) {
  return <section className="overflow-hidden rounded-xl border border-border bg-card max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0">{children}</section>;
}

/** A muted band closing the panel, for the line that applies to the whole page. */
function PanelFooter({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={cn(SECTION, "flex gap-2.5 border-t border-border bg-sidebar py-3.5 text-[13px] leading-relaxed text-muted-foreground")}>
      {icon}
      <span>{children}</span>
    </div>
  );
}

/**
 * The service and Waka at either end of one row. A dashed line with a link mark while the link is still to be made; a
 * solid accent line with a check once it is. The service's own logo leads so the person can tell at a glance which
 * account they are about to hand over.
 */
function Pairing({ serviceName, iconUrl, channelIcon, linked = false }: {
  serviceName: string;
  iconUrl: string | null;
  channelIcon?: BrandChannelId | null;
  linked?: boolean;
}) {
  return (
    <div className="flex items-center" aria-hidden>
      <span className="flex size-[52px] shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-white">
        {channelIcon ? <ChannelLogo id={channelIcon} className="size-7" /> : <ServiceIcon name={serviceName} url={iconUrl} className="size-7 text-[17px]" />}
      </span>
      {linked ? (
        <span className="flex flex-1 items-center">
          <span className="h-0.5 flex-1 bg-primary" />
          <span className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3.5" strokeWidth={3} />
          </span>
          <span className="h-0.5 flex-1 bg-primary" />
        </span>
      ) : (
        <span className="relative mx-3 flex flex-1 items-center justify-center">
          <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-input-hover" />
          <span className="relative flex size-7 items-center justify-center rounded-md border border-input bg-card text-muted-foreground">
            <Link2 className="size-3.5" strokeWidth={2} />
          </span>
        </span>
      )}
      <WakaMark className="size-[52px] shrink-0" />
    </div>
  );
}

function Steps({ items }: { items: string[] }) {
  const { t } = useLocale();
  return (
    <section>
      <h2 className="text-[12px] font-semibold tracking-[0.04em] text-muted-foreground">{t("connectStepsTitle")}</h2>
      <ol className="mt-4 space-y-3.5">
        {items.map((item, index) => (
          <li key={item} className="flex items-start gap-3.5">
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center text-[12px] font-semibold tabular-nums",
                index === 0 ? "bg-primary text-primary-foreground" : "border border-input text-muted-foreground",
              )}
            >
              {index + 1}
            </span>
            <span className={cn("pt-0.5 text-[15px] leading-snug", index === 0 ? "font-medium text-foreground" : "text-muted-foreground")}>{item}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** A warning note for the cases where the page cannot go on as asked. */
function Notice({ children }: { children: React.ReactNode }) {
  return <p className="border border-warning-dot/45 bg-warning-bg px-3.5 py-3 text-[14px] leading-relaxed text-warning">{children}</p>;
}

/** What a chat sign-in link is for. Nothing happens until the person presses a button, which posts the form. */
export function ConnectRequestView({ request }: { request: ConnectRequest | null }) {
  const { t } = useLocale();
  if (!request) {
    return <ConnectResult tone="muted" icon={<Link2Off className="size-5" />} title={t("connectDoneExpiredTitle")} body={t("connectExpired")} />;
  }
  const service = request.serviceName;
  const title = request.account
    ? t("connectReconnectTitle", { service })
    : request.scope === "team"
      ? t("connectTeamTitle", { service })
      : t("connectPersonalTitle", { service });
  const scope = request.account
    ? t("connectScopeReconnect", { label: request.account })
    : request.scope === "team"
      ? t("connectScopeTeam", { org: request.orgName })
      : t("connectScopePersonal", { name: request.memberName });
  const steps = [t("connectStepSignIn", { service }), t("connectStepResume")];
  return (
    <AuthShell>
      <Panel>
        <div className={cn(SECTION, "pt-8 pb-7")}>
          <Pairing serviceName={service} iconUrl={request.iconUrl} />
          <h1 className="mt-7 text-[26px] leading-[1.25] font-semibold tracking-[-0.01em] text-balance">{title}</h1>
          <p className="mt-2 text-[14px] text-muted-foreground">{scope}</p>
        </div>

        <div className={cn(SECTION, "space-y-6 border-t border-border pt-6 pb-7")}>
          {request.adminRequired ? (
            <>
              <Notice>{t("connectAdminRequired")}</Notice>
              <Link href={`/login?next=${encodeURIComponent(`/connect/${request.token}`)}`} className={cn(buttonVariants(), authButtonClass)}>
                {t("connectSignInAsAdmin")}
              </Link>
            </>
          ) : request.signInRequired ? (
            request.signedInAsOther ? (
              <Notice>{t("connectWrongAccount", { name: request.memberName })}</Notice>
            ) : (
              <>
                <Notice>{t("connectSignInRequired", { service })}</Notice>
                <Link href={`/login?next=${encodeURIComponent(`/connect/${request.token}`)}`} className={cn(buttonVariants(), authButtonClass)}>
                  {t("connectSignInToContinue")}
                </Link>
              </>
            )
          ) : (
            <>
              {request.mode === "oauth" ? <Steps items={steps} /> : null}
              <div className="space-y-3">
                {request.usable.length ? <p className="text-[14px] text-muted-foreground">{t("connectUseHint")}</p> : null}
                {request.usable.map((account) => (
                  <form key={account.id} method="post" action="/api/connect/start">
                    <input type="hidden" name="token" value={request.token} />
                    <input type="hidden" name="use" value={account.id} />
                    <Button type="submit" variant="outline" className={authButtonClass}>{t("connectUseAccount", { label: account.label })}</Button>
                  </form>
                ))}
                {request.mode === "oauth" ? (
                  <form method="post" action="/api/connect/start">
                    <input type="hidden" name="token" value={request.token} />
                    <Button type="submit" className={cn(authButtonClass, "h-12")}>
                      {t("connectGoTo", { service })}
                      <ArrowRight className="size-4" strokeWidth={2} />
                    </Button>
                  </form>
                ) : (
                  <Notice>{t(request.mode === "web_only" ? "connectUnavailable" : "connectUnsupported")}</Notice>
                )}
              </div>
            </>
          )}
        </div>

        <PanelFooter icon={<ShieldCheck className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} />}>
          {t("connectOnlyFor", { name: request.memberName })}
        </PanelFooter>
      </Panel>
    </AuthShell>
  );
}

const DONE: Record<string, { title: TranslationKey; body: TranslationKey; tone: Tone }> = {
  connected: { title: "connectDoneConnectedTitle", body: "connectConnected", tone: "success" },
  used: { title: "connectDoneUsedTitle", body: "connectUsed", tone: "success" },
  processing: { title: "connectDoneProcessingTitle", body: "connectProcessing", tone: "waiting" },
  failed: { title: "connectDoneFailedTitle", body: "connectFailed", tone: "error" },
  expired: { title: "connectDoneExpiredTitle", body: "connectExpired", tone: "muted" },
  admin_required: { title: "connectDoneBlockedTitle", body: "connectAdminRequired", tone: "error" },
  unavailable: { title: "connectDoneBlockedTitle", body: "connectUnavailable", tone: "error" },
  unsupported: { title: "connectDoneBlockedTitle", body: "connectUnsupported", tone: "error" },
  error: { title: "connectDoneBlockedTitle", body: "connectError", tone: "error" },
};

type Tone = "success" | "waiting" | "error" | "muted";

const TONE_CLASS: Record<Tone, string> = {
  success: "bg-primary text-primary-foreground",
  waiting: "border border-border text-primary",
  error: "border border-destructive/30 bg-destructive/5 text-destructive",
  muted: "rounded-xl border border-border bg-muted text-muted-foreground",
};

function ConnectResult({ tone, icon, title, body, children, pairing, footer }: {
  tone: Tone;
  icon: React.ReactNode;
  title: string;
  body: string;
  children?: React.ReactNode;
  pairing?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <AuthShell>
      <Panel>
        <div className={cn(SECTION, "pt-8 pb-7")}>
          {pairing ?? <span className={cn("flex size-11 items-center justify-center", TONE_CLASS[tone])}>{icon}</span>}
          <h1 className="mt-7 text-[26px] leading-[1.25] font-semibold tracking-[-0.01em] text-balance">{title}</h1>
          <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{body}</p>
          {children}
        </div>
        {footer ? <PanelFooter>{footer}</PanelFooter> : null}
      </Panel>
    </AuthShell>
  );
}

/** The result of a chat sign-in. While the provider has not reported back yet, it checks again every few seconds. */
export function ConnectDoneView({ state, service, iconUrl, channelIcon, delivery, code }: {
  state: string;
  service: string;
  iconUrl: string | null;
  channelIcon?: BrandChannelId | null;
  delivery: string;
  code: string;
}) {
  const { t } = useLocale();
  const processing = state === "processing";
  useEffect(() => {
    if (!processing) return;
    const timer = window.setTimeout(() => window.location.replace("/connect/callback"), 3000);
    return () => window.clearTimeout(timer);
  }, [processing]);
  const done = DONE[state] ?? DONE.expired!;
  const ended = ["connected", "used"].includes(state) && delivery !== "delivered";
  const icon = {
    success: <Check className="size-5" strokeWidth={3} />,
    waiting: <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" />,
    error: <CircleAlert className="size-5" />,
    muted: <Clock className="size-5" />,
  }[done.tone];
  const pairing = service && done.tone === "success"
    ? <Pairing serviceName={service} iconUrl={iconUrl} channelIcon={channelIcon} linked />
    : undefined;
  return (
    <ConnectResult
      tone={done.tone}
      icon={icon}
      pairing={pairing}
      title={t(done.title, { service })}
      body={t(done.body, { service, code })}
      footer={processing ? null : t("connectCloseHint")}
    >
      {ended ? <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">{t("connectChatEnded")}</p> : null}
    </ConnectResult>
  );
}
