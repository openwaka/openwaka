"use client";

import * as React from "react";
import Link from "next/link";
import { Check, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "cn";
import { openCatalogItem } from "@/lib/analytics/catalog-interactions";
import { sendJson } from "@/lib/api/real-client";
import { CATEGORY_LABEL_KEYS } from "@/lib/connector-categories";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { listedPlugins, type ListedPlugin } from "@/lib/plugin-list";
import { useTeamAdmin } from "./ask-admin";
import { SectionCount } from "./connector-shared";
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

export function PluginList({ plugins, catalog, orgId, install }: {
  plugins: ListedPlugin[]; catalog: ReturnType<typeof usePluginCatalog>; orgId: string;
  /** Opens the preview. Only for admins. */
  install?: (plugin: ListedPlugin) => void;
}) {
  const { t, locale } = useLocale();
  const [all, setAll] = React.useState(false);
  if (!plugins.length) return null;
  // On a phone the cards are one below the other, so the first three leave the connectors within reach.
  const short = !all && !catalog.searching && plugins.length > 3;
  function action(plugin: ListedPlugin, index: number) {
    if (catalog.items === undefined) return null;
    const own = catalog.items?.find(item => item.listed === plugin.id);
    const found = own ?? catalog.items?.find(item => item.name === plugin.packageName);
    if (!found) return install ? <Button size="sm" onClick={() => install(plugin)}>{t("pluginInstall")}</Button>
      : <AskAdmins orgId={orgId} plugin={plugin} reload={catalog.reload} />;
    return <>
      {!own && <p className="text-2sm text-muted-foreground">{t("pluginSameName", { name: plugin.packageName })}</p>}
      {own?.newer && <p className="text-2sm font-medium text-primary">{t("pluginListNewer")}</p>}
      <Link href={"/connector?plugin=" + found.id} className="flex items-center gap-1 text-2sm font-medium text-success"
        onNavigate={() => openCatalogItem("plugins", index, catalog.searching ? "search" : "browse", orgId)}>
        <Check className="size-4" aria-hidden />{t("pluginComplete")}<ChevronRight className="size-4" aria-hidden />
      </Link>
    </>;
  }
  return <section aria-labelledby="listed-plugins" className="space-y-3">
    <div className="flex items-center gap-2">
      <h2 id="listed-plugins" className="text-md font-semibold text-foreground">{t("pluginList")}</h2>
      <SectionCount count={plugins.length} />
    </div>
    <ul className={cn("grid grid-cols-1 gap-3 has-[details[open]]:items-start sm:grid-cols-2 lg:grid-cols-3",
      short && "max-sm:[&>li:nth-child(n+4)]:hidden")}>{plugins.map((plugin, index) => {
      const item = { name: plugin.packageName, displayName: plugin.name, icon: plugin.icon, author: plugin.author, license: plugin.license,
        skills: plugin.skills.map(name => ({ name, description: "" })), connections: plugin.services };
      return <li key={plugin.id} aria-label={plugin.name} className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 text-sm">
        <PluginSummary item={item} />
        <p>{plugin.summary[locale]}</p>
        <p className="text-2sm text-muted-foreground">{plugin.author} · {t(CATEGORY_LABEL_KEYS[plugin.category])}</p>
        <details><summary className="cursor-pointer text-2sm text-primary">{t("pluginInspect")}</summary>
          <div className="pt-3"><PluginContents item={item} /></div>
        </details>
        <div className="mt-auto flex flex-col items-start gap-2">{action(plugin, index)}</div>
      </li>;
    })}</ul>
    {short && <Button variant="outline" className="w-full sm:hidden" onClick={() => setAll(true)}>{t("pluginMore")}</Button>}
  </section>;
}
