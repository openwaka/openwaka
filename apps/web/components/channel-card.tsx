"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { cn } from "cn";

import { ChannelLogo, type BrandChannelId } from "@/components/brand-icons";
import { PageLoadError } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocale, type TranslationKey } from "@/lib/i18n";

/** Where self-hosting admins set each chat app up. */
const SETUP_GUIDE = "https://github.com/setall-ai/setall/blob/main/docs/deploy/self-host-on-vercel.md";
const SETUP_ANCHORS: Record<BrandChannelId, string> = { whatsapp: "connect-whatsapp", telegram: "telegram", imessage: "imessage", slack: "slack", teams: "microsoft-teams", email: "email" };
export const CHANNEL_NAMES: Record<BrandChannelId, string> = { whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage", slack: "Slack", teams: "Microsoft Teams", email: "Email" };
/** The app's name as shown: a brand name everywhere, except that "Email" is a word to translate. */
export const channelName = (id: BrandChannelId, t: ReturnType<typeof useLocale>["t"]) => id === "email" ? t("channelEmail") : CHANNEL_NAMES[id];

const outlineLink = cn(buttonVariants({ variant: "outline", size: "sm" }));

/** The frame of one chat app on the Chat apps page: logo, name, one status line and the actions. */
function ChannelCard({ id, status, action }: { id: BrandChannelId; status: React.ReactNode; action?: React.ReactNode }) {
  const name = channelName(id, useLocale().t);
  return (
    <section aria-label={name} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 px-4 py-3 sm:min-h-19">
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-card">
        <ChannelLogo id={id} className="size-6" />
      </span>
      <div className="min-w-0 space-y-0.5">
        <h3 className="text-md font-medium text-foreground">{name}</h3>
        <div className="text-2sm text-muted-foreground">{status}</div>
      </div>
      {/* Beside the status on wider screens; under it on a phone, so the status keeps the width. */}
      {action ? <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:row-start-1 sm:justify-self-end">{action}</div> : null}
    </section>
  );
}

export type ChannelState =
  | { is: "loading" }
  /** `unlisted`: it is not known whether the team is offered this app, so it gets no row. */
  | { is: "error"; error: TranslationKey; onRetry(): void; unlisted?: boolean }
  /**
   * `detail` is one fact after the status. `manage` is the app's settings page or opens its dialog; without it there is no
   * Manage. `reconnect` stands in for both actions when someone was sent here to install the app again.
   */
  | {
    is: "connected"; label?: string; detail?: string; openUrl: string | null; onOpenChat?(): void;
    manage?: string | (() => void); reconnect?: React.ReactNode;
  }
  /** `note` replaces "Not connected" for someone who cannot connect the app. */
  | { is: "disconnected"; note?: string; connect?: React.ReactNode };

/**
 * A chat app this deployment offers. Every app gets its status line and its actions from here: Open chat and Manage when
 * connected, one Connect button when not. Anything else about an app belongs behind Manage.
 */
export function ChannelRow({ id, state }: { id: BrandChannelId; state: ChannelState }) {
  const { t } = useLocale();
  switch (state.is) {
    case "loading":
      return <ChannelCard id={id} status={<Skeleton className="h-3 w-24" />} />;
    case "error":
      return <ChannelNotLoaded id={id} {...state} />;
    case "disconnected":
      return <ChannelCard id={id} status={<p>{state.note ?? t("botsPhaseNotBound")}</p>} action={state.connect} />;
    case "connected": {
      const { label, detail, openUrl, onOpenChat, manage, reconnect } = state;
      return (
        <ChannelCard
          id={id}
          status={<ChannelConnected label={label} detail={detail} />}
          action={reconnect ?? (openUrl || manage ? (
            <>
              {openUrl ? <ChannelOpenLink href={openUrl} onClick={onOpenChat} /> : null}
              {typeof manage === "string" ? (
                <Link href={manage} className={outlineLink}>{t("botsActionManage")}</Link>
              ) : manage ? (
                <Button type="button" variant="outline" size="sm" onClick={manage}>{t("botsActionManage")}</Button>
              ) : null}
            </>
          ) : null)}
        />
      );
    }
  }
}

type NotLoaded = { error: TranslationKey; retry(): void };
const ReportNotLoaded = React.createContext<((id: BrandChannelId, failure: NotLoaded | null) => void) | null>(null);

/** Around the apps of a page: says once that some did not load, with one Retry for all. */
export function ChannelLoads({ children }: { children: React.ReactNode }) {
  const { t } = useLocale();
  const [failures, setFailures] = React.useState<Partial<Record<BrandChannelId, NotLoaded>>>({});
  const report = React.useCallback((id: BrandChannelId, failure: NotLoaded | null) => setFailures((all) => {
    const next = { ...all };
    if (failure) next[id] = failure;
    else delete next[id];
    return next;
  }), []);
  const failed = Object.values(failures);
  const reason = failed[0]?.error;
  return (
    <ReportNotLoaded value={report}>
      {reason ? (
        <PageLoadError message={t("channelsLoadError", { reason: t(reason === "errorServer" ? "errorGeneric" : reason) })} onRetry={() => { for (const { retry } of failed) retry(); }} />
      ) : null}
      {children}
    </ReportNotLoaded>
  );
}

function ChannelNotLoaded({ id, error, onRetry, unlisted }: { id: BrandChannelId } & Extract<ChannelState, { is: "error" }>) {
  const { t } = useLocale();
  const report = React.use(ReportNotLoaded);
  const retry = React.useRef(onRetry);
  React.useEffect(() => { retry.current = onRetry; });
  React.useEffect(() => {
    report?.(id, { error, retry: () => retry.current() });
    return () => report?.(id, null);
  }, [error, id, report]);
  if (!report) return (
    <ChannelCard id={id} status={<p role="alert">{t(error)}</p>}
      action={<Button type="button" variant="outline" size="sm" onClick={onRetry}>{t("retry")}</Button>} />
  );
  return unlisted ? null : <ChannelCard id={id} status={<p>{t("channelNotLoaded")}</p>} />;
}

/** The one button of an app that is not connected. A submit button when no `onClick` is given. */
export function ChannelConnectButton({ onClick }: { onClick?(): void }) {
  const { t } = useLocale();
  return <Button type={onClick ? "button" : "submit"} variant="outline" size="sm" onClick={onClick}>{t("botsActionConnect")}</Button>;
}

/**
 * Primary external button on a connected chat-app row that jumps straight into chatting with Waka. An `sms:` or `mailto:`
 * link opens in place: the system hands it to another app, and a new tab would stay behind empty.
 */
function ChannelOpenLink({ href, onClick }: { href: string; onClick?: () => void }) {
  const { t } = useLocale();
  const newTab = !/^(?:sms|mailto):/.test(href);
  return (
    <a
      href={href}
      onClick={onClick}
      target={newTab ? "_blank" : undefined}
      rel={newTab ? "noopener noreferrer" : undefined}
      className={cn(buttonVariants({ size: "sm" }))}
    >
      {t("chatAppOpenChat")}
      <ArrowUpRight aria-hidden data-icon="inline-end" />
    </a>
  );
}

/** The green "Connected" status, with an optional detail after it. On a phone the detail may move to a second line, in one piece. */
export function ChannelConnected({ label, detail }: { label?: string; detail?: string }) {
  const { t } = useLocale();
  return (
    <p className="break-words text-muted-foreground sm:truncate">
      <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-success-dot align-middle" />
      <span className="font-medium text-success">{label ?? t("botsPhaseConnected")}</span>{" "}
      {detail ? <span>· <span className="inline-block sm:inline">{detail}</span></span> : null}
    </p>
  );
}

/**
 * A chat app this deployment has no credentials for. Admins see that it isn't set up, what it gives the team, and a link
 * to the self-hosting guide (which has the technical steps); members only learn it isn't available yet.
 */
export function UnconfiguredChannelCard({ id, admin, setupHint }: { id: BrandChannelId; admin: boolean; setupHint: string }) {
  const { t } = useLocale();
  return (
    <ChannelCard
      id={id}
      status={
        admin ? (
          <p>
            <span className="font-medium">{t("chatAppNotSetUp")}</span> · {setupHint}
          </p>
        ) : (
          <p>{t("chatAppNotAvailable")}</p>
        )
      }
      action={
        admin ? (
          <a href={`${SETUP_GUIDE}#${SETUP_ANCHORS[id]}`} target="_blank" rel="noreferrer" className={outlineLink}>
            {t("chatAppSetupGuide")}
            <ArrowUpRight aria-hidden data-icon="inline-end" />
          </a>
        ) : null
      }
    />
  );
}
