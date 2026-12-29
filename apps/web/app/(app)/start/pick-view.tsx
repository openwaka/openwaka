"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, Globe, LoaderCircle } from "lucide-react";

import { ServiceIcon } from "@/components/connector-shared";
import { LeaveAppSheet } from "@/components/leave-app-sheet";
import { PhoneSheet, sheetRowClass } from "@/components/phone-sheet";
import type { SignInService } from "@/lib/api/catalog-connection";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { signsInWithGoogle, UPDATE_TITLE, updateHref, type StartUpdateId } from "@/lib/start-updates";
import { cn } from "cn";

import { Notice, StartOnceScript, useStartOnce } from "../connect/connect-view";
import { cardClass, plainCtaClass, StartPage } from "./start-page";

/** What Waka finds in the tool of each row. */
const FINDS: Record<StartUpdateId, TranslationKey> = {
  visitors: "startFindsVisitors",
  shipped: "startFindsShipped",
  emails: "startFindsMail",
  meetings: "startFindsMeetings",
  prices: "startNoTool",
};

type Update = { id: StartUpdateId; services: SignInService[] };
type Choice = { update: StartUpdateId; service: SignInService };
type Sheet = { kind: "which"; update: Update } | ({ kind: "leave" | "failed" } & Choice);

const rowClass = "flex min-h-16 w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default";

/** Asks for a tool that the company uses, and has the person sign in to it. Waka's first update comes from there. */
export function PickView({ updates, inSlack, incomplete, failed, notice, handoff, skipHref }: {
  updates: Update[];
  /** The team has Waka in Slack, so the updates go there. */
  inSlack: boolean;
  /** The catalog is unavailable, so only updates that need no tool are here. */
  incomplete: boolean;
  /** What the person tried to connect for an update, and did not. */
  failed: Choice | null;
  notice: TranslationKey | null;
  /** Set inside an app such as Instagram: how the person goes on in their phone's own browser. */
  handoff: { url: string; userAgent: string } | null;
  skipHref: string;
}) {
  const { t } = useLocale();
  const { starting, submitting } = useStartOnce();
  const [sheet, setSheet] = useState<Sheet | null>(failed && { kind: "failed", ...failed });
  const close = () => setSheet(null);

  /** A button that opens the sign-in page of a service. It is a form, so it works before the page's script does. */
  const signIn = ({ update, service }: Choice, className: string, content: React.ReactNode) =>
    handoff && signsInWithGoogle(service.service) ? (
      <button key={service.service} type="button" onClick={() => setSheet({ kind: "leave", update, service })} className={className}>{content}</button>
    ) : (
      <form key={service.service} method="post" action="/api/connect/start" onSubmit={submitting(service.service)}>
        <input type="hidden" name="update" value={update} />
        <input type="hidden" name="service" value={service.service} />
        <button type="submit" disabled={starting !== null} aria-busy={starting === service.service} className={className}>{content}</button>
      </form>
    );
  const spinner = <LoaderCircle aria-hidden className="size-5 shrink-0 animate-spin text-primary motion-reduce:animate-none" />;

  const row = (update: Update) => {
    const { id, services } = update;
    const [first, second] = services;
    const name = !first ? t(UPDATE_TITLE[id]) : !second ? first.name : t("startEither", { one: first.name, other: second.name.replace(/ Calendar$/, "") });
    const busy = services.some(({ service }) => service === starting);
    const content = (
      <>
        {first
          ? <ServiceIcon name={first.name} url={first.iconUrl} className="size-8 rounded-sm" />
          : <Globe aria-hidden className="size-8 shrink-0 p-0.5 text-primary" strokeWidth={1.8} />}
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-semibold">{name}</span>
          <span className="block text-sm text-balance text-muted-foreground">{t(FINDS[id])}</span>
        </span>
        {/* The arrow's box is mostly empty on both sides. Pulled out, the arrow stands as far from the edge as the logo. */}
        <span className="-mr-1.5 shrink-0">{busy ? spinner : <ChevronRight aria-hidden className="size-5 text-muted-foreground" />}</span>
      </>
    );
    if (!first || services.some(({ connected }) => connected)) return <Link href={updateHref(id)} className={rowClass}>{content}</Link>;
    if (second) return <button type="button" onClick={() => setSheet({ kind: "which", update })} className={rowClass}>{content}</button>;
    return signIn({ update: id, service: first }, rowClass, content);
  };

  return (
    <StartPage title={t("startPick")} about={t(inSlack ? "startPickAboutSlack" : "startPickAbout")} foot={<Link href={skipHref} className={plainCtaClass}>{t("startSkip")}</Link>}>
      <StartOnceScript />
      {notice ? <div role="alert" className="mt-4"><Notice>{t(notice)}</Notice></div> : null}
      <ul className={cn(cardClass, "mt-5 divide-y divide-border")}>{updates.map((update) => <li key={update.id}>{row(update)}</li>)}</ul>
      {incomplete ? (
        <div className="mt-4 space-y-3">
          <Notice>{t("connectToolsUnavailable")}</Notice>
          <a href="" className="inline-block text-md font-medium text-primary hover:underline">{t("retry")}</a>
        </div>
      ) : null}

      <PhoneSheet open={sheet?.kind === "which"} title={t("startWhich")} close={t("close")} onClose={close}>
        <div className="mt-4 space-y-2">
          {sheet?.kind === "which" ? sheet.update.services.map((service) => signIn({ update: sheet.update.id, service }, sheetRowClass(), (
            <span className="flex items-center gap-3">
              <ServiceIcon name={service.name} url={service.iconUrl} className="size-8 rounded-sm" />
              <span className="min-w-0 flex-1 truncate">{service.name}</span>
              {starting === service.service ? spinner : null}
            </span>
          ))) : null}
        </div>
      </PhoneSheet>
      <PhoneSheet open={sheet?.kind === "failed"} title={sheet?.kind === "failed" ? t("startNotConnected", { service: sheet.service.name }) : ""} close={t("close")} onClose={close}>
        <p className="pl-2 text-md text-muted-foreground">{t("startUnchanged")}</p>
        <div className="mt-4 space-y-2">
          {sheet?.kind === "failed" ? signIn(sheet, sheetRowClass(true), t("loginRetry")) : null}
          <button type="button" onClick={close} className={sheetRowClass()}>{t("startAnother")}</button>
        </div>
      </PhoneSheet>
      {handoff ? (
        <LeaveAppSheet
          open={sheet?.kind === "leave"}
          onClose={close}
          url={sheet?.kind === "leave" ? `${handoff.url}?${new URLSearchParams({ update: sheet.update, service: sheet.service.service })}` : handoff.url}
          userAgent={handoff.userAgent}
          copy={{
            title: t("startOpenIn"), inside: t("startNoGoogle"), insideOther: t("startNoGoogleHere"), back: t("startOpenBack"),
            copy: t("membersCopyLink"), copied: t("telegramLinkCopied"), close: t("close"),
          }}
        />
      ) : null}
    </StartPage>
  );
}
