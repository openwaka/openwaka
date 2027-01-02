"use client";

import * as React from "react";
import { ArrowUpRight, Check, Loader2 } from "lucide-react";
import useSWR from "swr";

import { authMarks, loadServiceAccounts } from "@/components/connector-shared";
import { ServiceConnectDialog } from "@/components/service-connect-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { openCatalogItem } from "@/lib/analytics/catalog-interactions";
import { fetchConnectorCatalog, fetchIntegrations } from "@/lib/api/real-client";
import { useLocale } from "@/lib/i18n";
import { catalogApp, platformState, skillPlatform, type SkillPlatform } from "@/lib/skill-accounts";
import { aisaReady, isCatalogList, isIntegrations, type ServiceAccount } from "@/lib/unified-catalog";

// The workbench cache is scoped to this member and team. Refresh after returning from a sign-in tab.
const refresh = { revalidateOnFocus: true, focusThrottleInterval: 0, dedupingInterval: 500 };

function Connected() {
  const { t } = useLocale();
  return <span className="inline-flex items-center gap-1 text-success"><Check className="size-4" aria-hidden />{t("skillAccountConnected")}</span>;
}

function Unavailable({ retry }: { retry: () => void }) {
  const { t } = useLocale();
  return <span className="text-muted-foreground">{t("skillAccountsUnavailable")} <Button size="sm" variant="link" onClick={retry}>{t("retry")}</Button></span>;
}

function AppAction({ orgId, service, track }: { orgId: string; service: string; track: () => void }) {
  const { t } = useLocale();
  // Only look up a catalog ID, never a value supplied by a file. Some apps need team setup first.
  const { data, mutate } = useSWR(["skill-app", orgId, service], () => loadServiceAccounts(orgId, service), refresh);
  if (!data) return <Loader2 className="size-4 animate-spin" aria-hidden />;
  if (!data.body) return <Unavailable retry={() => void mutate()} />;
  const { accounts, canManage, service: card } = data.body;
  if (accounts.some(account => account.status === "active")) return <Connected />;
  const setup = !authMarks(card).length;
  if (setup && !card.oauthSetup?.configurable) return <span>{t("skillAccountsUnavailable")}</span>;
  if (setup && !canManage) return <span>{t("skillAccountsAdmin")}</span>;
  const reconnect = accounts.some(account => account.canManage);
  const href = "/connector/" + encodeURIComponent(service) + (setup || reconnect ? "" : "?add");
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={track} className={buttonVariants({ variant: "outline", size: "sm" })}>
      {t(setup ? "skillAccountsSetup" : reconnect ? "connectorReconnectAction" : "connectorConnectAction")}<ArrowUpRight aria-hidden />
    </a>
  );
}

export function SkillAccounts({ providers, plugin, inset = plugin }: { providers: string[]; plugin?: boolean; inset?: boolean }) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const [connecting, setConnecting] = React.useState<(SkillPlatform & { reconnect?: ServiceAccount }) | null>(null);
  const rows = providers.map(provider => ({ provider, target: skillPlatform(provider) }));
  const all = useSWR(orgId && rows.some(r => r.target) ? ["skill-platforms", orgId] : null, async ([, org]) => {
    const res = await fetchIntegrations(org);
    return res.status === 200 && isIntegrations(res.body) ? res.body : null;
  }, refresh);
  const useApps = rows.some(r => !r.target) || (all.data && !aisaReady(all.data));
  const catalog = useSWR(orgId && useApps ? ["skill-apps", orgId] : null, async ([, org]) => {
    const res = await fetchConnectorCatalog(org);
    return res.status === 200 && isCatalogList(res.body) ? new Map(res.body.services.map(item => [item.service, item])) : null;
  }, refresh);
  if (!orgId) return null;

  const finished = () => {
    setConnecting(null);
    void all.mutate();
  };
  const title = t(plugin ? "pluginSkillAccounts" : "skillAccountsTitle");
  return (
    <section className={inset ? undefined : "px-4 pt-4 md:px-8"}>
      {/* The same column as the banner above it. */}
      <div className={inset ? undefined : "mx-auto max-w-[780px]"}>
        <h2 className="mb-2 text-sm font-medium">{title}</h2>
        <ul aria-label={title} className="divide-y divide-border rounded-lg border border-border text-sm">
          {rows.map(({ provider, target }, index) => {
            const track = () => openCatalogItem("connectors", index, plugin ? "browse" : "skill_detail", orgId);
            let label = provider;
            let action: React.ReactNode = <Loader2 className="size-4 animate-spin" aria-hidden />;
            if (target && (!all.data || aisaReady(all.data))) {
              const { platform, source } = target;
              label = source === "ads" && platform.social ? t("skillAccountsAds", { name: platform.id === "meta" ? "Meta" : platform.name }) : platform.name;
              const state = all.data && platformState(target, all.data);
              if (state === "connected") action = <Connected />;
              else if (state === "admin") action = <span>{t("skillAccountsAdmin")}</span>;
              else if (state === "choose") action = (
                <a href={"/connector/" + encodeURIComponent(platform.id)} target="_blank" rel="noopener noreferrer"
                  onClick={track} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  {t("connectorReconnectAction")}<ArrowUpRight aria-hidden />
                </a>
              );
              else if (state === "connect" || (state && typeof state === "object")) {
                const reconnect = state === "connect" ? undefined : state;
                action = (
                  <Button size="sm" variant="outline" onClick={() => { track(); setConnecting({ ...target, reconnect }); }}>
                    {t(reconnect ? "connectorReconnectAction" : "connectorConnectAction")}
                  </Button>
                );
              } else if (state !== undefined) action = <Unavailable retry={() => void all.mutate()} />;
            } else if (catalog.data) {
              const app = catalogApp(provider, catalog.data);
              if (app && app.service !== "aisa") {
                label = app.displayName;
                action = app.accounts.active ? <Connected /> : <AppAction orgId={orgId} service={app.service} track={track} />;
              } else action = null;
            } else if (catalog.data === null) action = <Unavailable retry={() => void catalog.mutate()} />;
            return (
              <li key={provider} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5">
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{label}</span>
                {action}
              </li>
            );
          })}
        </ul>
        {connecting && <ServiceConnectDialog orgId={orgId} platform={connecting.platform} initialSource={connecting.source} reconnect={connecting.reconnect}
          onClose={finished} onConnected={finished} />}
      </div>
    </section>
  );
}
