"use client";

import * as React from "react";
import Link from "next/link";
import { Check, ChevronRight, Loader2 } from "lucide-react";
import { openCatalogItem } from "@/lib/analytics/catalog-interactions";
import { sendJson } from "@/lib/api/real-client";
import { CATEGORY_LABEL_KEYS } from "@/lib/connector-categories";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { listedPlugins, type ListedPlugin } from "@/lib/plugin-list";
import { CopyAdminLink, useTeamAdmin } from "./ask-admin";
import { PluginContents, PluginSummary, type usePluginCatalog } from "./plugin-catalog";
import { Button } from "./ui/button";

/** The list is part of the app, so searching it never waits for GitHub or the connector catalog. */
export function searchListedPlugins(query: string, category: string | null, locale: Locale, t: (key: TranslationKey) => string) {
  const needle = query.trim().toLowerCase();
  return listedPlugins.filter(plugin => (!category || plugin.category === category) && [
    plugin.name, plugin.author, plugin.summary[locale], t(CATEGORY_LABEL_KEYS[plugin.category]), ...plugin.skills,
    ...plugin.services.flatMap(service => [service.name, service.domain]),
  ].join(" ").toLowerCase().includes(needle));
}

function AskAdmins({ orgId, plugin, reload }: { orgId: string; plugin: ListedPlugin; reload: () => void }) {
  const { t, locale } = useLocale();
  const [busy, setBusy] = React.useState(false);
  const [answer, setAnswer] = React.useState<"recent" | "failed" | string[]>();
  const admin = useTeamAdmin(answer === "failed" ? orgId : null);
  async function ask() {
    if (busy) return;
    setBusy(true);
    const { status, body } = await sendJson("/api/orgs/" + orgId + "/plugins/request", "POST", { id: plugin.id });
    setBusy(false);
    if (body.error === "already_installed") return reload();
    setAnswer(status === 200 && Array.isArray(body.admins) ? body.admins : status === 429 ? "recent" : "failed");
  }
  if (Array.isArray(answer)) return <p role="status" className="text-2sm">{t("pluginAsked", { names: new Intl.ListFormat(locale).format(answer) })}</p>;
  return <>
    {answer && <p role="alert" className="text-2sm">{answer === "recent" ? t("pluginAskedRecently") : t("pluginAskFailed", { admin })}</p>}
    {answer !== "recent" && <Button size="sm" variant="outline" disabled={busy} onClick={ask}>
      {busy && <Loader2 className="animate-spin" />}{t("pluginAsk")}
    </Button>}
  </>;
}

export function ListedPluginCard({ plugin, index, catalog, orgId, install, linked }: {
  plugin: ListedPlugin; index: number; catalog: ReturnType<typeof usePluginCatalog>; orgId: string;
  linked?: boolean;
  /** Opens the preview. Only for admins. */
  install?: (plugin: ListedPlugin) => void;
}) {
  const { t, locale } = useLocale();
  const openedByLink = React.useRef(linked);
  function action() {
    if (!catalog.items) return null;
    const found = catalog.items.find(item => item.name === plugin.packageName);
    if (!found) return install ? <Button size="sm" onClick={() => install(plugin)}>{t("pluginInstall")}</Button>
      : <>
        <AskAdmins orgId={orgId} plugin={plugin} reload={catalog.reload} />
        <CopyAdminLink orgId={orgId} path={"/connector?" + new URLSearchParams({ q: plugin.name, listed: plugin.id })} />
      </>;
    return <>
      <p className="text-2sm text-muted-foreground">{t("pluginSameName", { name: plugin.packageName })}</p>
      <Link href={"/connector?plugin=" + found.id} className="flex items-center gap-1 text-2sm font-medium text-success"
        onNavigate={() => openCatalogItem("plugins", index, catalog.searching ? "search" : "browse", orgId)}>
        <Check className="size-4" aria-hidden />{t("pluginComplete")}<ChevronRight className="size-4" aria-hidden />
      </Link>
    </>;
  }
  const item = { name: plugin.packageName, displayName: plugin.name, icon: plugin.icon, author: plugin.author, license: plugin.license,
    skills: plugin.skills.map(name => ({ name, description: "" })), connections: plugin.services };
  return <li aria-label={plugin.name} className="min-w-0 rounded-xl border border-border bg-card text-sm">
    <details className="group/listing" open={linked} onToggle={event => {
      if (openedByLink.current) { openedByLink.current = false; return; }
      if (event.currentTarget.open) openCatalogItem("plugins", index, catalog.searching ? "search" : "browse", orgId);
    }}>
      <summary className="flex min-h-[76px] cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-4 py-3 hover:bg-row-hover [&::-webkit-details-marker]:hidden">
        <PluginSummary item={item} directory />
        <span className="sr-only">{t("pluginInspect")}</span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-open/listing:rotate-90" />
      </summary>
      <div className="space-y-3 border-t border-border p-4 [overflow-wrap:anywhere]">
        <p>{plugin.summary[locale]}</p>
        <p className="text-2sm text-muted-foreground">{t("pluginList")} · {plugin.author} · {t(CATEGORY_LABEL_KEYS[plugin.category])}</p>
        <PluginContents item={item} />
        <div className="flex flex-col items-start gap-2">{action()}</div>
      </div>
    </details>
  </li>;
}
