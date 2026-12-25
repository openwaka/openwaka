"use client";

import { useState } from "react";
import { Check, LoaderCircle, Search, ShieldCheck } from "lucide-react";
import { cn } from "cn";

import { ServiceIcon } from "@/components/connector-shared";
import { Input } from "@/components/ui/input";
import type { SignInService } from "@/lib/api/catalog-connection";
import { DEPARTMENT_NAME, type Department } from "@/lib/departments";
import { useLocale, type TranslationKey } from "@/lib/i18n";

import { Notice, useStartOnce } from "./connect-view";
import { DepartmentMark, InviteePage, linkClass } from "./invitee-page";

/** What Waka can tell from a tool that it suggests. */
const TELLS: Record<string, TranslationKey> = {
  gmail: "connectToolsMail",
  googlecalendar: "connectToolsMeetings",
  google_analytics: "connectToolsVisitors",
  github: "connectToolsShipped",
  googleads: "connectToolsAds",
  posthog: "connectToolsSignups",
  outlook: "connectToolsMail",
  outlook_calendar: "connectToolsMeetings",
  google_search_console: "connectToolsSearches",
  klaviyo: "connectToolsEmailing",
  hubspot: "connectToolsDeals",
  salesforce: "connectToolsDeals",
  linear: "connectToolsIssues",
  clickup: "connectToolsIssues",
  trello: "connectToolsIssues",
  stripe: "connectToolsPayments",
  quickbooks: "connectToolsBooks",
};
/** Suggested to a department before the tools that suit every job. */
const SUITS: Record<Department, string[]> = {
  marketing: ["googleads", "google_analytics", "google_search_console", "klaviyo"],
  sales: ["hubspot", "salesforce"],
  engineering: ["github", "linear", "posthog"],
  finance: ["stripe", "quickbooks"],
  operations: ["clickup", "trello"],
  other: [],
};
const SUITS_ALL = ["gmail", "googlecalendar", "google_analytics", "github", "googleads", "posthog", "outlook", "outlook_calendar"];
const SUGGESTED_COUNT = 4;
/** Names too long for a card or under an icon. The logo next to them says whose they are. */
const SHORT_NAMES: Record<string, string> = { googlecalendar: "Calendar", google_analytics: "Analytics", google_search_console: "Search Console" };
/** Three rows of icons. Search finds the rest. */
const MORE_COUNT = 12;

/**
 * Where a colleague invited in Slack connects their own tools, one after another. It says by name whose accounts these become:
 * whoever else got the link and signs in would hand theirs to that colleague.
 */
export function ToolsView({ token, personName, orgName, department, updateComing, services, failed, slackUrl }: {
  token: string;
  personName: string;
  orgName: string;
  department: Department;
  /** Waka is about to send them their first update. */
  updateComing: boolean;
  /** Null when the catalog is unavailable. */
  services: SignInService[] | null;
  /** The name of the service that just did not connect. */
  failed: string | null;
  slackUrl: string | null;
}) {
  const { t } = useLocale();
  const { starting, submitting } = useStartOnce();
  const [query, setQuery] = useState("");

  const connected = services?.filter((item) => item.connected) ?? [];
  const open = services?.filter((item) => !item.connected) ?? [];
  const suggested = [...new Set([...SUITS[department], ...SUITS_ALL])].flatMap((id) => open.find((item) => item.service === id) ?? []).slice(0, SUGGESTED_COUNT);
  const more = open.filter((item) => !suggested.includes(item)).slice(0, MORE_COUNT);
  const needle = query.trim().toLowerCase();
  const found = needle ? (services ?? []).filter((item) => [item.service, item.name, ...item.searchAliases].join(" ").toLowerCase().includes(needle)) : null;

  /** A button that opens the service's own sign-in page. Each is a form, so it works before the page's script does. */
  const signIn = (item: SignInService, className: string, iconClass: string, label: React.ReactNode) => (
    <form key={item.service} method="post" action="/api/connect/start" onSubmit={submitting(item.service)} className="flex min-w-0">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="service" value={item.service} />
      <button
        type="submit"
        disabled={starting !== null}
        aria-busy={starting === item.service}
        className={cn("group min-w-0 flex-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", className)}
      >
        <span className={iconClass}>
          {starting === item.service
            ? <LoaderCircle className="size-7 animate-spin p-1 text-primary motion-reduce:animate-none" />
            : <ServiceIcon name={item.name} url={item.iconUrl} className="size-7 rounded-sm" />}
        </span>
        {label}
      </button>
    </form>
  );

  return (
    <InviteePage personName={personName} orgName={orgName}>
      <main className="flex-1 space-y-6 px-5 pt-4 pb-8">
        <div>
          <h1 className="text-2.5xl font-semibold tracking-tight text-balance">{t(connected.length ? "connectToolsTitleMore" : "connectToolsTitle")}</h1>
          <p className="mt-1 text-md text-muted-foreground">{t("connectToolsOnly", { name: personName })}</p>
          {services?.length ? (
            <div className="relative mt-4">
              <Search className="pointer-events-none absolute top-3 left-3 size-5 text-muted-foreground" strokeWidth={1.8} aria-hidden />
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("connectToolsSearch")}
                aria-label={t("connectToolsSearch")}
                autoComplete="off"
                enterKeyHint="search"
                className="h-11 pl-10"
              />
            </div>
          ) : null}
          {failed ? <div role="alert" className="mt-4"><Notice>{t("connectToolsFailed", { service: failed })}</Notice></div> : null}
        </div>

        {!services?.length ? (
          <div className="space-y-3">
            <Notice>{t("connectToolsUnavailable")}</Notice>
            <a href={`/connect/${token}`} className={cn(linkClass, "inline-block")}>{t("retry")}</a>
          </div>
        ) : found ? (
          found.length ? (
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
              {found.map((item) => (
                <li key={item.service}>
                  {item.connected ? (
                    <div className="flex items-center gap-3 px-4 py-3">
                      <ServiceIcon name={item.name} url={item.iconUrl} className="size-7 rounded-sm" />
                      <span className="min-w-0 flex-1 truncate text-md font-medium">{item.name}</span>
                      <Check className="size-4 text-success" strokeWidth={2.5} aria-label={t("connectorSectionConnected")} />
                    </div>
                  ) : signIn(item, "flex items-center gap-3 px-4 py-3 text-left hover:bg-accent focus-visible:-outline-offset-2", "shrink-0", (
                    <span className="min-w-0 flex-1 truncate text-md font-medium">{item.name}</span>
                  ))}
                </li>
              ))}
            </ul>
          ) : (
            <div className="space-y-2 text-md">
              <p role="status">{t("connectorToolEmpty")}</p>
              {slackUrl ? <a href={slackUrl} className={linkClass}>{t("connectToolsAsk")}</a> : null}
            </div>
          )
        ) : (
          <>
            {connected.length ? (
              <section>
                <h2 className="text-md font-semibold">{t("connectorSectionConnected")}</h2>
                <ul className="mt-3 flex flex-wrap gap-2">
                  {connected.map((item) => (
                    <li key={item.service} className="flex max-w-full items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-md font-medium">
                      <ServiceIcon name={item.name} url={item.iconUrl} className="size-5 rounded-xs" />
                      <span className="min-w-0 truncate">{item.name}</span>
                      <Check className="size-4 shrink-0 text-success" strokeWidth={2.5} aria-hidden />
                    </li>
                  ))}
                </ul>
                {updateComing ? <p className="mt-3 text-md text-muted-foreground">{t("connectToolsSoon")}</p> : null}
              </section>
            ) : null}
            {suggested.length ? (
              <section>
                <div className="flex items-center gap-2">
                  <DepartmentMark department={department} />
                  <h2 className="flex-1 text-md font-semibold">{t(DEPARTMENT_NAME[department])}</h2>
                  <a href={`/connect/${token}?role=change`} className={linkClass}>{t("connectToolsChange")}</a>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  {suggested.map((item) => signIn(item, "flex items-center gap-2 rounded-xl border border-border bg-card py-3 pr-1 pl-3 text-left hover:border-input-hover", "shrink-0", (
                    <span className="min-w-0">
                      <span className="block text-md font-medium">{SHORT_NAMES[item.service] ?? item.name}</span>
                      <span className="block text-2sm text-muted-foreground">{t(TELLS[item.service]!)}</span>
                    </span>
                  )))}
                </div>
              </section>
            ) : null}
            {more.length ? (
              <section>
                <h2 className="text-md font-semibold">{t("connectToolsMore")}</h2>
                <div className="mt-3 grid grid-cols-4 gap-x-2 gap-y-4">
                  {more.map((item) => signIn(item, "flex flex-col items-center gap-2 rounded-xl", "flex size-14 items-center justify-center rounded-xl border border-border bg-card group-hover:border-input-hover", (
                    <span className="line-clamp-2 w-full text-center text-xs break-words">{SHORT_NAMES[item.service] ?? item.name}</span>
                  )))}
                </div>
              </section>
            ) : null}
          </>
        )}
        {services?.length ? (
          <p className="flex gap-2 text-sm text-muted-foreground">
            <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} />
            {t("connectOnlyFor", { name: personName })}
          </p>
        ) : null}
      </main>

      {slackUrl ? (
        <footer className="sticky bottom-0 flex justify-end border-t border-border bg-background px-5 py-4">
          <a href={slackUrl} className={cn(linkClass, connected.length > 0 && "font-semibold")}>{t(connected.length ? "connectToolsDone" : "connectToolsSkip")}</a>
        </footer>
      ) : null}
    </InviteePage>
  );
}
