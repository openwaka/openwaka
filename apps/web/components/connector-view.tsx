"use client";

import { openCatalogItem, useCatalogSearch } from "@/lib/analytics/catalog-interactions";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AtSign,
  Search,
  Banknote,
  Code,
  FileText,
  HardDrive,
  LayoutGrid,
  ListChecks,
  MapPin,
  Megaphone,
  MessageSquare,
  Palette,
  Server,
  ChartLine,
  ShieldCheck,
  Sparkles,
  Store,
  Check,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";
import { EmptyState } from "@/components/empty-state";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RevealMore } from "@/components/reveal-more";
import { fetchConnectorCatalog, fetchIntegrations } from "@/lib/api/real-client";
import { DICTIONARY, useLocale, type TranslationKey } from "@/lib/i18n";
import { CATEGORY_LABEL_KEYS } from "@/lib/connector-categories";
import { useDemo } from "@/lib/state";
import { isCatalogList, isIntegrations, unifyCatalog, type Integrations } from "@/lib/unified-catalog";
import {
  authMarks, ConnectDialog, loadServiceAccounts, SectionCount, ServiceIcon, type AccountRow, type CatalogCard, type ConnectionScope,
} from "@/components/connector-shared";
import { AddCustom, CustomList, matchCustom, useMcpServers, useCustomApis } from "@/components/mcp-servers";
import { PluginImport } from "./plugin-import";
import { RemovedPlugin, type RemovalNotice } from "./plugin-removal";
import { InstalledPluginCard, InstalledPlugins, PluginDetail, usePluginCatalog } from "./plugin-catalog";
import { pluginDirectory } from "@/lib/plugin-directory";
import { ListedPluginCard, searchListedPlugins } from "./plugin-list";
import { listedPlugins } from "@/lib/plugin-list";
import { Badge } from "@/components/ui/badge";

type CatalogCategory = { id: string; displayName: string; count: number };
type CatalogSort = "popular" | "name";
type CatalogTab = "all" | "connected" | "mcp";
/** The select's value for every category. Category IDs have no hyphen. */
const ALL_CATEGORIES = "all-categories";
type AccountCounts = CatalogCard["accounts"];

/**
 * GET /api/orgs/:orgId/connectors: the whole visible catalog in one response, already in "popular" order.
 * Mirrors `CatalogList` in lib/api/catalog-connection.ts; search, filters and sorting happen here.
 */
export type CatalogListItem = {
  service: string;
  displayName: string;
  iconUrl: string | null;
  description: string | null;
  searchAliases: string[];
  categoryIds: string[];
  accounts: AccountCounts & Partial<Record<ConnectionScope | "shared", AccountCounts>>;
  /** Ready without an account. It stays first in every order. */
  builtIn?: true;
  /** A custom API or MCP server of the team or of this member, with its own page. The note says why it does not work yet. */
  custom?: { kind: "custom_api" | "mcp"; href: string; note?: TranslationKey };
};

/** `service` is `social` or `ads` for an account that AIsa connects, as in the address of its page. */
type ExpiredAccount = {
  id: string;
  service: string;
  displayName: string;
  iconUrl: string | null;
  label: string;
  scope: ConnectionScope;
  canManage: boolean;
  manager: string | null;
};

export type CatalogList = {
  runtime: "ready" | "unconfigured";
  canManage: boolean;
  /** Missing from a server of the previous version during a deploy. */
  expired?: ExpiredAccount[];
  categories: CatalogCategory[];
  services: CatalogListItem[];
};

/** Cards rendered at a time. One batch is taller than a large screen; the next is added before its end scrolls into view. */
const BATCH = 48;

/** What the page reads. */
type Loaded = { list: CatalogList; all: Integrations };

/** The last catalog read per team, so coming back to the page renders at once while a fresh read runs. */
const catalogCache = new Map<string, Loaded>();

/** How much of the last list was shown, so Back from a service page finds the page as tall as it was and keeps its place. */
let lastShown = { list: "", count: BATCH };

export function ConnectorView() {
  const { t, locale } = useLocale();
  const { organizationId, canManageOrg } = useDemo();
  const searchParams = useSearchParams();
  const [query, setQuery] = React.useState(() => searchParams.get("q") ?? "");
  const [pickedCategory, setCategory] = React.useState<string | null>(() => categoryParam(searchParams.get("category")));
  const [sort, setSort] = React.useState<CatalogSort>(() => sortParam(searchParams.get("sort")));
  const [tab, setTab] = React.useState<CatalogTab>(() => tabParam(searchParams.get("tab")));
  const [revealed, setRevealed] = React.useState(() => lastShown);
  const mcp = useMcpServers();
  const rest = useCustomApis();
  const [importing, setImporting] = React.useState<{ team: string; listed?: string }>();
  const [loaded, setLoaded] = React.useState<(Loaded & { orgId: string }) | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  /** Bumped by Retry to read the catalog again. */
  const [revision, setRevision] = React.useState(0);

  const found = organizationId ? (loaded?.orgId === organizationId ? loaded : catalogCache.get(organizationId) ?? null) : null;
  const [pluginAccess, setPluginAccess] = React.useState<{ orgId: string; admin: boolean }>();
  const pluginTeam = pluginAccess?.orgId === organizationId ? organizationId : null;
  const pluginAdmin = canManageOrg && pluginAccess?.admin === true;
  const plugins = usePluginCatalog(pluginTeam, query);
  // Keep the receipt here: the plugin's detail view and its last catalog row both disappear.
  const [removed, setRemoved] = React.useState<RemovalNotice>();
  const receipt = pluginAdmin && removed && removed.orgId === pluginTeam &&
    <RemovedPlugin notice={removed} dismiss={() => setRemoved(undefined)} />;
  const pluginCount = plugins.visible?.length ?? 0;
  const pluginId = searchParams.get("plugin");
  const canAddPersonal = Boolean(mcp.body?.canAddPersonal ?? rest.canAddPersonal);
  // An admin has the button from the start. Whether a member has it is a team setting, which arrives with the custom list.
  const canAddCustom = canManageOrg || canAddPersonal;
  const customActions = {
    canAddTeam: canManageOrg, canAddPersonal,
    install: pluginAdmin && pluginTeam ? () => setImporting({ team: pluginTeam }) : undefined,
    reload: () => { mcp.reload(); rest.reload(); },
  };
  const addCustom = canAddCustom && <AddCustom key={organizationId} {...customActions} />;
  const installDialog = pluginAdmin && pluginTeam && importing?.team === pluginTeam
    ? <PluginImport key={pluginTeam} orgId={pluginTeam} listed={importing.listed} close={() => setImporting(undefined)} reload={plugins.reload} /> : null;
  const catalog = React.useMemo(() => {
    const all = found && unifyCatalog(found.list, found.all, (key) => DICTIONARY[locale][key]);
    if (!all || !pluginTeam) return all;
    // Every recommended plugin can be filtered, also when no service shares its category.
    const missing = [...new Set(listedPlugins.map((plugin) => plugin.category))].filter((id) => !all.categories.some((item) => item.id === id));
    return { ...all, categories: [...all.categories, ...missing.map((id) => (
      { id, displayName: id, count: listedPlugins.filter((plugin) => plugin.category === id).length }))] };
  }, [found, locale, pluginTeam]);
  // A shared link or a team switch can name a category this catalog does not have. It shows everything then.
  const category = catalog && !catalog.categories.some((item) => item.id === pickedCategory) ? null : pickedCategory;

  // One read per team (and per Retry); everything the user clicks afterwards is worked out from it here.
  React.useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    // A connector catalog outage must not block management of local plugin packages.
    const integrations = fetchIntegrations(organizationId).then(all => {
      if (!cancelled) setPluginAccess(all.status === 200 && isIntegrations(all.body) && all.body.pluginPreview === true
        ? { orgId: organizationId, admin: all.body.canManage } : undefined);
      return all;
    });
    void Promise.all([fetchConnectorCatalog(organizationId), integrations]).then(([res, all]) => {
      if (cancelled) return;
      const failed = res.status !== 200 || !isCatalogList(res.body) ? res : all.status !== 200 || !isIntegrations(all.body) ? all : null;
      if (failed) {
        setError(typeof failed.body?.error === "string" ? failed.body.error : "request_failed");
        return;
      }
      const next = { list: res.body as CatalogList, all: all.body as Integrations };
      catalogCache.set(organizationId, next);
      setError(next.all.unavailable.length ? "connector_failed" : null);
      setLoaded({ orgId: organizationId, ...next });
    });
    return () => {
      cancelled = true;
    };
  }, [organizationId, revision]);

  // The filters live in the address without a navigation, so going back or sharing the link restores them.
  React.useEffect(() => {
    const params = new URLSearchParams();
    const trimmed = query.trim();
    if (trimmed) params.set("q", trimmed);
    if (category) params.set("category", category);
    if (sort === "name") params.set("sort", "name");
    if (tab !== "all") params.set("tab", tab);
    const next = params.toString();
    if (next !== catalogQuery(window.location.search)) {
      window.history.replaceState(window.history.state, "", next ? `${window.location.pathname}?${next}` : window.location.pathname);
    }
  }, [category, query, sort, tab]);

  const initialLoading = !error && catalog === null;
  const trimmedQuery = query.trim();
  // While someone searches, every count is of what matches, so an empty list never stands beside a full category.
  const matching = React.useMemo(() => {
    const needle = trimmedQuery.toLowerCase();
    return (catalog?.services ?? []).filter(item => !needle || searchText(item).includes(needle) ||
      (pluginTeam && (isConnected(item) || item.custom) && matchesQuery(item, needle)));
  }, [catalog, pluginTeam, trimmedQuery]);
  const directory = pluginTeam ? pluginDirectory(matching, plugins.items ?? [], plugins.visible ?? [],
    searchListedPlugins(query, null, locale, t), tab === "all" && catalog ? category : null, sort === "name") : null;
  const categories = (catalog?.categories ?? []).map(item => ({
    ...item,
    count: directory ? directory.count(item.id) : matching.filter(({ categoryIds }) => categoryIds.includes(item.id)).length,
  }));
  const catalogTotal = catalog ? matching.length : null;
  const custom = mcp.body && rest.apis ? matchCustom(query, mcp.body.servers, rest.apis) : null;
  // The catalog names the category. Until it arrives, the ID gives the label of a known one.
  const selectedLabel = category ? categoryLabel(categories.find((item) => item.id === category) ?? { id: category, displayName: category }, t) : t("connectorSectionAll");

  const results = React.useMemo(() => {
    const filtered = matching.filter((item) => !category || item.categoryIds.includes(category));
    // "Popular" is the order the server sends.
    return sort === "name" ? filtered.sort(byName) : filtered;
  }, [category, matching, sort]);
  const connected = React.useMemo(() => (catalog?.services ?? []).filter(isConnected).sort(byName), [catalog]);
  const visibleConnected = trimmedQuery ? connected.filter((item) => matchesQuery(item, trimmedQuery)) : connected;
  const resultCount = tab === "all" ? (directory ? directory.added.length + directory.more.length : results.length)
    : directory?.addedCount ?? visibleConnected.length;
  useCatalogSearch("connectors", organizationId, trimmedQuery, tab === "all" ? category : null,
    catalog && catalog.runtime !== "unconfigured" && !error && tab !== "mcp" && (!pluginTeam || plugins.items) ? resultCount : null);
  const listKey = [organizationId, category, sort, trimmedQuery].join("\n");
  const shown = revealed.list === listKey ? revealed.count : BATCH;
  const revealMore = () => {
    lastShown = { list: listKey, count: shown + BATCH };
    setRevealed(lastShown);
  };
  /** Return to the start of the list only after it has scrolled under the controls; visible results must not jump. */
  const showStart = () => {
    const section = document.getElementById("connector-all")?.closest("section");
    if (section && section.getBoundingClientRect().top < Number.parseFloat(getComputedStyle(section).scrollMarginTop)) section.scrollIntoView({ block: "start" });
  };
  const pickCategory = (next: string | null) => {
    setCategory(next);
    showStart();
  };
  const clearFilters = () => {
    setQuery("");
    setCategory(null);
  };
  const noResults = <EmptyState title={t("connectorNoResults")} action={<Button type="button" variant="outline" onClick={clearFilters}>{t("clear")}</Button>} />;
  const pickSort = (next: CatalogSort) => {
    setSort(next);
    showStart();
  };

  const attention = catalog?.expired?.length ? (
    <NeedsAttention key={organizationId} organizationId={organizationId} accounts={catalog.expired} reload={() => setRevision((value) => value + 1)} />
  ) : null;

  if (pluginTeam && pluginId) return <PluginDetail key={pluginTeam + "/" + pluginId} catalog={plugins} id={pluginId} orgId={pluginTeam}
    admin={pluginAdmin} onRemoved={setRemoved} back={() => window.history.replaceState(null, "", "/connector")} />;
  if (pluginTeam && directory) {
    const filter = { directory: true, categories, total: directory.total, value: category, onChange: pickCategory };
    const first = !trimmedQuery && (tab !== "all" || !category) && plugins.items && !error && catalog &&
      !directory.added.some(item => !("builtIn" in item && item.builtIn));
    const starters = catalog?.services.filter(item => ["gmail", "shopify"].includes(item.service)) ?? [];
    const empty = !initialLoading && !error && plugins.items && !directory.added.length &&
      (tab === "connected" || !directory.more.length);
    const suggestion = first && <li className={cn("flex min-h-[76px] flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-border px-4 py-3",
      directory.added.length ? "@min-[572px]:col-start-2 @min-[572px]:-col-end-1" : "col-span-full")}>
      <div className="min-w-0 flex-1 basis-48 text-sm">
        <p className="font-medium">{t("pluginDirectoryFirst")}</p>
        {tab === "all" && <p className="text-2sm text-muted-foreground">{t("pluginDirectoryTry")}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {starters.map((item, index) => <Link key={item.service} href={"/connector/" + item.service}
          className={buttonVariants({ size: "sm", variant: index ? "outline" : "default" })}
          onNavigate={() => openCatalogItem("connectors", index, "browse", organizationId)}>
          {t("pluginDirectoryConnect", { name: item.displayName })}
        </Link>)}
        {tab === "connected" && <Button variant="outline" size="sm" onClick={() => setTab("all")}>{t("connectorBrowseAll")}</Button>}
      </div>
    </li>;
    const cards = (items: typeof directory.added, added: boolean) =>
      <ul className={cn(GRID_CLASS, "items-start")}>
        {items.map((item, index) => {
          if ("service" in item) return <li key={"service:" + item.service}>
            <ServiceCard service={item} directory onOpen={() => openCatalogItem(catalogOf(item), index,
              trimmedQuery || (tab === "all" && category) ? "search" : added ? "connected" : "browse", organizationId)} />
          </li>;
          if ("source" in item) return <li key={"installed:" + item.id}>
            <InstalledPluginCard item={item} catalog={plugins} index={index} directory />
          </li>;
          return <ListedPluginCard key={"listed:" + item.id} plugin={item} index={index} catalog={plugins} orgId={pluginTeam}
            linked={searchParams.get("listed") === item.id && trimmedQuery === item.name}
            install={pluginAdmin ? plugin => setImporting({ team: pluginTeam, listed: plugin.id }) : undefined} />;
        })}
        {added && suggestion}
      </ul>;
    return (
      <Tabs value={tab} onValueChange={value => setTab(tabParam(typeof value === "string" ? value : null))} className="@container min-w-0 gap-6">
        <PageHeader title={t("pluginDirectory")} actions={addCustom}
          description={t(pluginAdmin ? "pluginDirectoryAdmin" : "pluginDirectoryMember")} />
        {installDialog}
        {receipt}
        {attention}
        <div className="flex flex-wrap items-center gap-3">
          <TabsList className="mr-auto h-auto max-w-full flex-wrap group-data-[orientation=horizontal]/tabs:h-auto @max-[640px]:w-full max-[26rem]:*:gap-1 max-[26rem]:*:px-1.5 max-[26rem]:*:text-[13px]">
            <TabsTrigger value="all">{t("connectorCategoryAll")}{catalog && plugins.items && <TabCount value={directory.total} />}</TabsTrigger>
            <TabsTrigger value="connected">{t("pluginDirectoryAdded")}{catalog && plugins.items && <TabCount value={directory.addedCount} />}</TabsTrigger>
            <TabsTrigger value="mcp">{t("pluginDirectoryCustom")}{custom && plugins.items && <TabCount value={custom.servers.length + custom.apis.length + pluginCount} />}</TabsTrigger>
          </TabsList>
          {tab === "all" && <CategorySelect {...filter} label={category ? selectedLabel : t("connectorCategoryAll")} />}
          {tab !== "mcp" && <SortSelect value={sort} onChange={pickSort} />}
          <SearchInput wrapperClassName="w-full @max-[844px]:order-first @min-[844px]:w-70" value={query}
            placeholder={t("pluginDirectorySearch")} onChange={event => setQuery(event.target.value)} />
        </div>
        {tab !== "mcp" && <TabsContent value={tab} className="min-w-0 space-y-8">
          {error && <PageLoadError error={error} onRetry={() => setRevision(value => value + 1)} />}
          {plugins.items === null && <PageLoadError message={t("pluginLoadFailed")} onRetry={plugins.reload} />}
          {catalog?.runtime === "unconfigured" && <p className="text-sm text-muted-foreground">{t("connectorRuntimeMissing")}</p>}
          {(directory.added.length > 0 || first) && <section aria-labelledby="added-plugins" className="space-y-3">
            <h2 id="added-plugins" className="flex items-center gap-2 text-lg font-semibold">{t("pluginDirectoryAdded")}<SectionCount count={directory.added.length} /></h2>
            {cards(directory.added, true)}
          </section>}
          {tab === "all" && (directory.more.length > 0 || category) && <section aria-labelledby="connector-all" className="scroll-mt-15 space-y-3 md:scroll-mt-3">
            <h2 id="connector-all" className="text-lg font-semibold">{t("pluginDirectoryMore")}</h2>
            <CategoryPills {...filter} />
            {directory.more.length > 0 && cards(directory.more.slice(0, shown), false)}
            {directory.more.length > shown && <RevealMore key={listKey + "\n" + shown} onReveal={revealMore} />}
          </section>}
          {initialLoading && <GridSkeleton />}
          {empty && !first && <EmptyState className="min-w-0 border-none bg-transparent px-2 [overflow-wrap:anywhere]"
            title={<>
              <Search aria-hidden className="mx-auto mb-3 size-11 rounded-xl border border-border p-3 text-muted-foreground" />
              <span className="text-lg font-semibold">{trimmedQuery ? t("pluginDirectoryNoMatch", { query: trimmedQuery }) : t("connectorNoResults")}</span>
            </>}
            description={<Button size="sm" variant="link" onClick={clearFilters}>{t("clear")}</Button>}
            action={canAddCustom && <AddCustom {...customActions} inline />} />}
        </TabsContent>}
        <TabsContent value="mcp" className="space-y-6">
          <InstalledPlugins catalog={plugins} />
          <CustomList rest={rest} query={query} state={mcp} pluginCount={pluginCount} onClear={clearFilters} />
        </TabsContent>
      </Tabs>
    );
  }

  // Without the connector service there is no catalog to browse or filter; custom integrations still work.
  if (catalog?.runtime === "unconfigured") {
    return (
      <div className="space-y-8">
        <PageHeader actions={addCustom} title={t("connectorTitle")} description={t("connectorRuntimeMissing")} />
        <section aria-labelledby="connector-mcp" className="space-y-4">
          <h2 id="connector-mcp" className="text-base font-semibold text-foreground">{t("customTab")}</h2>
          <CustomList rest={rest} query="" state={mcp} />
        </section>
      </div>
    );
  }

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(tabParam(typeof value === "string" ? value : null))} className="gap-0">
      <div className="mb-7">
        <PageHeader actions={addCustom} title={t("connectorTitle")} />
      </div>
      {attention ? <div className="mb-8">{attention}</div> : null}
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <SearchInput
          wrapperClassName="sm:w-80"
          value={query}
          placeholder={t("connectorSearchPlaceholder")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <TabsList className="max-w-full flex-wrap *:transition-colors group-data-[orientation=horizontal]/tabs:h-auto max-sm:w-full max-[24rem]:*:gap-1 max-[24rem]:*:px-1.5 max-[24rem]:*:text-[13px]">
          <TabsTrigger value="all">
            {t("connectorCategoryAll")}
            {initialLoading || catalogTotal === null ? null : <TabCount value={catalogTotal} />}
          </TabsTrigger>
          <TabsTrigger value="connected">
            {t("connectorSectionConnected")}
            {initialLoading ? null : <TabCount value={visibleConnected.length} />}
          </TabsTrigger>
          <TabsTrigger value="mcp">
            {t("customTab")}
            {custom ? <TabCount value={custom.servers.length + custom.apis.length} /> : null}
          </TabsTrigger>
        </TabsList>
      </div>

      <div className="space-y-10 pt-7">
        {/* Custom integrations do not come from the OOMOL catalog, so their tab never waits for it or shows its errors. */}
        {tab !== "mcp" && error ? (
          <PageLoadError error={error} onRetry={() => setRevision((value) => value + 1)} />
        ) : null}

        <TabsContent value="all" className="@container">
          {error && !catalog ? null : (
            <div className="grid items-start gap-8 @min-[844px]:grid-cols-[minmax(0,1fr)_240px]">
              {/* First in the document, though on the right: the keyboard would only get past the results at the end of the list. */}
              <CategoryList categories={categories} total={catalogTotal} value={category} onChange={pickCategory} />
              {/* scroll-mt: the phone header, then the padding the stuck controls add above their place. */}
              <section className="col-start-1 row-start-1 min-w-0 scroll-mt-15 md:scroll-mt-3" aria-labelledby="connector-all">
                {/* The filters stay in reach however far the list has scrolled. */}
                <div className="sticky top-12 z-10 -mt-3 flex items-center justify-between gap-2 bg-background py-3 md:top-0">
                  <div className="flex min-w-0 items-center gap-2 @max-[844px]:sr-only">
                    <h2 id="connector-all" className="truncate text-[20px] font-semibold tracking-[-0.01em] text-foreground">
                      {selectedLabel}
                    </h2>
                    {catalog ? <SectionCount count={results.length} /> : null}
                  </div>
                  <CategorySelect categories={categories} total={catalogTotal} value={category} label={selectedLabel} onChange={pickCategory} />
                  <SortSelect value={sort} onChange={pickSort} />
                </div>
                {!catalog ? (
                  <GridSkeleton />
                ) : results.length === 0 ? (
                  noResults
                ) : (
                  <>
                    <ServiceGrid services={results.slice(0, shown)} onOpen={(index) => openCatalogItem(catalogOf(results[index]), index, trimmedQuery || category ? "search" : "browse", organizationId)} />
                    {results.length > shown ? <RevealMore key={`${listKey}\n${shown}`} onReveal={revealMore} /> : null}
                  </>
                )}
              </section>
            </div>
          )}
        </TabsContent>

        <TabsContent value="connected">
          {initialLoading ? (
            <GridSkeleton />
          ) : !catalog ? null : visibleConnected.length === 0 ? (
            trimmedQuery ? noResults
              : <EmptyState title={t("connectorConnectedEmpty")} action={<Button type="button" variant="outline" onClick={() => setTab("all")}>{t("connectorBrowseAll")}</Button>} />
          ) : (
            <ServiceGrid services={visibleConnected} onOpen={(index) => openCatalogItem(catalogOf(visibleConnected[index]), index, trimmedQuery ? "search" : "connected", organizationId)} />
          )}
        </TabsContent>

        <TabsContent value="mcp">
          <CustomList rest={rest} query={query} state={mcp} onClear={clearFilters} />
        </TabsContent>
      </div>
    </Tabs>
  );
}

/** Accounts whose sign-in expired, above the tabs so no search or filter hides them. Reconnecting an app opens its own dialog here, and a social or ad account its page. */
function NeedsAttention({ organizationId, accounts, reload }: {
  organizationId: string | null;
  accounts: ExpiredAccount[];
  reload: () => void;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const [loading, setLoading] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<{ card: CatalogCard; account: AccountRow } | null>(null);

  const reconnect = async ({ id, service }: ExpiredAccount) => {
    if (!organizationId || loading) return;
    if (service === "social" || service === "ads") {
      router.push(`/connector/${service}/${encodeURIComponent(id)}?tab=settings`);
      return;
    }
    setLoading(id);
    const { body, error } = await loadServiceAccounts(organizationId, service);
    setLoading(null);
    if (!body) {
      toast.error(t("connectorLoadError"), { description: t(errorCopyKey(error)) });
      return;
    }
    const account = body.accounts.find((row) => row.id === id);
    if (account?.status === "expired" && account.canManage && authMarks(body.service).length > 0) setDialog({ card: body.service, account });
    // It changed since the list was read, or the service needs setup first. The service page says which.
    else router.push(`/connector/${encodeURIComponent(service)}`);
  };
  const close = () => {
    setDialog(null);
    reload();
  };

  return (
    <>
      <ExpiredAccounts accounts={accounts} loading={loading} onReconnect={(account) => void reconnect(account)} />
      {dialog ? (
        <ConnectDialog
          key={dialog.account.id}
          organizationId={organizationId}
          card={dialog.card}
          target={{ connectionId: dialog.account.id, label: dialog.account.label, scope: dialog.account.scope, adminApproval: dialog.account.adminApproval }}
          canManage
          onClose={close}
          onDone={close}
        />
      ) : null}
    </>
  );
}

export function ExpiredAccounts({ accounts, loading, onReconnect }: {
  accounts: ExpiredAccount[];
  loading: string | null;
  onReconnect: (account: ExpiredAccount) => void;
}) {
  const { t } = useLocale();
  return (
    <section aria-labelledby="connector-attention" className="space-y-3">
      <div className="flex items-center gap-2">
        <h2 id="connector-attention" className="text-base font-semibold text-foreground">{t("connectorAttention")}</h2>
        <SectionCount count={accounts.length} />
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {accounts.map((account) => (
          <li key={account.id} className="relative flex items-center gap-3.5 px-4 py-3.5 hover:bg-row-hover dark:hover:bg-accent">
            <ServiceIcon name={account.displayName} url={account.iconUrl} />
            <div className="min-w-0 flex-1 space-y-1">
              <Link
                href={`/connector/${encodeURIComponent(account.service)}/${encodeURIComponent(account.id)}`}
                prefetch={false}
                className="block truncate text-[15px] font-medium text-foreground outline-none after:absolute after:inset-0 focus-visible:underline"
              >
                {account.displayName} · {account.label}
              </Link>
              <p className="text-[13px] text-muted-foreground">
                <span className="font-medium text-warning">{t("connectorStatusExpired")}</span> · {whoReconnects(account, t)}
              </p>
            </div>
            {account.canManage ? (
              <Button type="button" variant="outline" size="sm" className="relative z-10 shrink-0" disabled={loading !== null} onClick={() => onReconnect(account)}>
                {t("connectorReconnectAction")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function whoReconnects({ scope, canManage, manager }: ExpiredAccount, t: ReturnType<typeof useLocale>["t"]): string {
  if (scope === "personal") return canManage ? t("connectorReconnectOnlyYou") : t("connectorReconnectPerson", { name: manager ?? "" });
  if (canManage) return t("connectorReconnectYouOrAdmin");
  return manager ? t("connectorReconnectPersonOrAdmin", { name: manager }) : t("connectorReconnectAdmin");
}

function TabCount({ value }: { value: number }) {
  return (
    <span className="font-normal text-muted-foreground tabular-nums">{value}</span>
  );
}

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  cross_border_ecommerce: Store,
  marketing: Megaphone,
  social: AtSign,
  finance: Banknote,
  data: ChartLine,
  productivity: ListChecks,
  communication: MessageSquare,
  documents: FileText,
  ai: Sparkles,
  storage: HardDrive,
  design_media: Palette,
  location: MapPin,
  developer_tools: Code,
  security: ShieldCheck,
};

/** OOMOL supplies English category names. Localize known categories and use OOMOL's name for new ones. */
function categoryLabel(category: { id: string; displayName: string }, t: (key: TranslationKey) => string): string {
  const key = (CATEGORY_LABEL_KEYS as Record<string, TranslationKey>)[category.id];
  return key ? t(key) : category.displayName;
}

function SortSelect({ value, onChange }: { value: CatalogSort; onChange: (next: CatalogSort) => void }) {
  const { t } = useLocale();
  return (
    <Select value={value} onValueChange={(next) => onChange(sortParam(next))}>
      <SelectTrigger aria-label={t("connectorSort")} className="shrink-0">
        <SelectValue>{(current) => t(current === "name" ? "connectorSortName" : "connectorSortPopular")}</SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align="end">
        <SelectItem value="popular">{t("connectorSortPopular")}</SelectItem>
        <SelectItem value="name">{t("connectorSortName")}</SelectItem>
      </SelectContent>
    </Select>
  );
}

type CategoryFilterProps = {
  directory?: boolean;
  categories: CatalogCategory[];
  total: number | null;
  value: string | null;
  onChange: (next: string | null) => void;
};

/** The rows of both category controls: All first, then every category with how many services it has. */
function useCategoryRows({ categories, total, directory }: Pick<CategoryFilterProps, "categories" | "total" | "directory">) {
  const { t } = useLocale();
  return [
    { id: null, label: t(directory ? "connectorCategoryAll" : "connectorSectionAll"), count: total, Icon: LayoutGrid },
    ...categories.map((item) => ({ id: item.id, label: categoryLabel(item, t), count: item.count, Icon: CATEGORY_ICONS[item.id] ?? LayoutGrid })),
  ] satisfies { id: string | null; label: string; count: number | null; Icon: LucideIcon }[];
}

function CategoryPills({ categories, total, value, onChange }: CategoryFilterProps) {
  const { t } = useLocale();
  const rows = useCategoryRows({ categories, total, directory: true });
  return <div role="group" aria-label={t("connectorCategoriesTitle")} className="hidden flex-wrap gap-2 @min-[844px]:flex">
    {rows.map(({ id, label, count }) => (
      <button type="button" key={id ?? ALL_CATEGORIES} aria-pressed={value === id} onClick={() => onChange(id)}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-2sm text-muted-foreground hover:bg-accent aria-pressed:border-foreground aria-pressed:font-medium aria-pressed:text-foreground">
        {label} <span className="text-xs tabular-nums">{count}</span>
      </button>
    ))}
  </div>;
}

/** The categories where no column fits beside two cards. It also names the list, so the heading is hidden there. */
function CategorySelect({ categories, total, directory, value, label: selectedLabel, onChange }: CategoryFilterProps & { label: string }) {
  const { t } = useLocale();
  const rows = useCategoryRows({ categories, total, directory });
  const selectedCount = rows.find((row) => row.id === value)?.count ?? null;
  return (
    <Select value={value ?? ALL_CATEGORIES} onValueChange={(next) => onChange(next === ALL_CATEGORIES ? null : next)}>
      <SelectTrigger aria-label={t("connectorCategoriesTitle")} className="min-w-0 flex-1 @min-[560px]:max-w-72 @min-[844px]:hidden">
        <SelectValue>
          {() => (
            <>
              <span className="truncate">{selectedLabel}</span>
              {selectedCount === null ? null : <span className="text-muted-foreground tabular-nums">{selectedCount}</span>}
            </>
          )}
        </SelectValue>
      </SelectTrigger>
      {/* Long names can need more room than the trigger has. */}
      <SelectContent alignItemWithTrigger={false} align="start" className="w-auto max-w-(--available-width) min-w-(--anchor-width)">
        {rows.map(({ id, label, count, Icon }) => (
          <SelectItem key={id ?? ALL_CATEGORIES} value={id ?? ALL_CATEGORIES} className="min-h-10 *:first:min-w-0 *:first:shrink">
            <Icon className="self-center text-muted-foreground" strokeWidth={1.7} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {count === null ? null : <span className="text-muted-foreground tabular-nums">{count}</span>}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The first load holds the column at about its final height. */
function CategoryRowsSkeleton() {
  return Array.from({ length: 15 }, (_, index) => (
    <div key={index} aria-hidden className="flex min-h-[36px] shrink-0 items-center gap-3 px-2.5">
      <Skeleton className="size-[17px]" />
      <Skeleton className="h-3.5 w-28" />
    </div>
  ));
}

/** The categories beside the results. All of them show where the screen is tall enough; the list scrolls inside otherwise. */
function CategoryList({ categories, total, value, onChange }: CategoryFilterProps) {
  const { t } = useLocale();
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const [hasMoreBelow, setHasMoreBelow] = React.useState(false);

  const syncScrollHint = React.useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 4);
  }, []);

  React.useEffect(() => {
    syncScrollHint();
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncScrollHint);
    observer.observe(el);
    return () => observer.disconnect();
  }, [categories.length, syncScrollHint]);

  React.useEffect(() => {
    const el = listRef.current;
    if (!el || !value) return;
    const active = el.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (active) {
      // Adjust only the list's own scrollTop so a selection never overrides the page's scroll back to the results.
      const elRect = el.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      if (activeRect.top < elRect.top) el.scrollTop -= elRect.top - activeRect.top;
      else if (activeRect.bottom > elRect.bottom) el.scrollTop += activeRect.bottom - elRect.bottom;
    }
    syncScrollHint();
  }, [value, categories.length, syncScrollHint]);

  const rows = useCategoryRows({ categories, total });
  return (
    <aside aria-labelledby="connector-categories" className="sticky top-6 col-start-2 row-start-1 hidden overflow-hidden rounded-xl border border-border bg-card @min-[844px]:block">
      <h2 id="connector-categories" className="border-b border-divider-subtle px-4 py-[15px] text-[15px] font-medium text-foreground">{t("connectorCategoriesTitle")}</h2>
      <div className="relative">
        <div
          ref={listRef}
          data-testid="connector-category-list"
          onScroll={syncScrollHint}
          className="flex max-h-[calc(100dvh-280px)] flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain p-2"
        >
          {total === null ? <CategoryRowsSkeleton /> : rows.map(({ id, label, count, Icon }) => {
            const active = value === id;
            return (
              <button
                key={id ?? "all"}
                type="button"
                aria-pressed={active}
                onClick={() => onChange(id)}
                className={cn(
                  "flex min-h-[36px] shrink-0 w-full items-center gap-3 rounded-lg px-2.5 text-left text-sm text-foreground outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                  active && "bg-accent font-medium",
                )}
              >
                <Icon className="size-[17px] shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {count === null ? null : <span className="text-[13px] text-muted-foreground tabular-nums">{count}</span>}
              </button>
            );
          })}
        </div>
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-card via-card/85 to-transparent transition-opacity duration-150",
            hasMoreBelow ? "opacity-100" : "opacity-0",
          )}
        />
      </div>
    </aside>
  );
}

/** The first load has the same card geometry as the results. */
function GridSkeleton() {
  return (
    <div aria-busy="true">
      <div aria-hidden className={GRID_CLASS}>
        {Array.from({ length: 24 }, (_, index) => (
          <div key={index} className="flex min-h-[76px] items-center gap-3.5 rounded-xl border border-border bg-card px-4 py-3.5">
            <Skeleton className="size-[38px] shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3 w-36 max-w-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const GRID_CLASS = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-3";

export function ServiceGrid({ services, onOpen }: { services: CatalogListItem[]; onOpen?: (index: number) => void }) {
  return (
    <div className={GRID_CLASS}>
      {services.map((service, index) => (
        <ServiceCard key={service.service} service={service} onOpen={() => onOpen?.(index)} />
      ))}
    </div>
  );
}

/** Keep the service name on its own row; metadata and account state share the second. */
function ServiceCard({ service, onOpen, directory }: { service: CatalogListItem; onOpen: () => void; directory?: boolean }) {
  const { t } = useLocale();
  const description = service.description?.trim();
  const CustomIcon = service.custom && (service.custom.kind === "mcp" ? Server : Code);
  // Prefetch on intent: the default would fetch a page for every card a long scroll passes.
  const [intent, setIntent] = React.useState(false);
  const prefetch = () => setIntent(true);
  return (
    <Link
      onNavigate={onOpen}
      prefetch={intent ? null : false}
      onMouseEnter={prefetch}
      onFocus={prefetch}
      onTouchStart={prefetch}
      href={service.custom?.href ?? `/connector/${encodeURIComponent(service.service)}`}
      className={cn("flex min-h-[76px] min-w-0 cursor-default items-center gap-3.5 rounded-xl border border-border bg-card px-4 py-3.5 text-left transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:hover:bg-accent", !directory && service.builtIn && "col-span-full border-primary/25 bg-primary/5 hover:bg-primary/8 dark:hover:bg-primary/10")}
    >
      {CustomIcon ? <CustomIcon aria-hidden className="size-[38px] shrink-0 rounded-lg bg-muted p-2 text-muted-foreground" /> : <ServiceIcon name={service.displayName} url={service.iconUrl} />}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span title={service.displayName} className="truncate text-[15px] font-medium text-foreground">{service.displayName}</span>
          {directory && service.custom && <Badge variant="secondary">{t("pluginDirectoryCustom")}</Badge>}
          {!directory && service.builtIn ? <Badge variant="info">{t("integrationBuiltIn")}</Badge> : null}
        </span>
        {directory ? <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
          {service.builtIn ? <span>{t("pluginDirectoryReady")}</span> : <>
            {service.custom || !isConnected(service) ? <span title={description} className="truncate">{description}</span> : null}
            {service.custom?.note ? <span>{t(service.custom.note)}</span> : <AccountState accounts={service.accounts} directory />}
          </>}
        </span> : <span className="flex min-w-0 items-center gap-2">
          <span title={description} className={cn("min-w-0 flex-1 text-[13px] text-muted-foreground", !service.builtIn && "truncate")}>{description}</span>
          {service.custom?.note ? <span className="shrink-0 text-[13px] font-medium text-muted-foreground">{t(service.custom.note)}</span> : <AccountState accounts={service.accounts} />}
        </span>}
      </span>
    </Link>
  );
}

function AccountState({ accounts, directory }: { accounts: CatalogListItem["accounts"]; directory?: boolean }) {
  const { t } = useLocale();
  const { active, expired, reconnecting } = accounts;
  if (active > 0) {
    const teamCount = accounts.team?.active;
    const sharedCount = accounts.shared?.active ?? 0;
    const privateCount = accounts.personal?.active;
    const label = teamCount === undefined || privateCount === undefined
      ? t("connectorAccountsActive", { count: active })
      : [
          teamCount > 0 && t("connectorAccountsTeam", { count: teamCount }),
          sharedCount > 0 && t(sharedCount === 1 ? "connectorAccountsSharedOne" : "connectorAccountsShared", { count: sharedCount }),
          privateCount > 0 && t(privateCount === 1 ? "connectorAccountsPrivateOne" : "connectorAccountsPrivate", { count: privateCount }),
        ].filter(Boolean).join(" · ");
    if (directory) return <>
      <span>{label}</span>
      {expired > 0 && <span className="font-medium text-warning">{t("connectorStatusExpired")}</span>}
      {reconnecting > 0 && <span>{t("connectorStatusReconnecting")}</span>}
    </>;
    return (
      <span className="flex min-w-0 items-center gap-1 text-[13px] font-medium text-success">
        <Check className="size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
        <span className="truncate" title={label}>{label}</span>
        {expired > 0 ? <span aria-label={t("connectorStatusExpired")} className="ml-0.5 size-1.5 shrink-0 rounded-full bg-warning-dot" /> : null}
      </span>
    );
  }
  if (expired > 0) {
    return <span className="truncate text-[13px] font-medium text-warning">{t("connectorStatusExpired")}</span>;
  }
  // Only a reconnect in progress: Sign-in expired here invited a second sign-in that failed the first.
  if (reconnecting > 0) {
    return <span className="truncate text-[13px] font-medium text-muted-foreground">{t("connectorStatusReconnecting")}</span>;
  }
  return null;
}

/** The fields a search for an integration matches, lowercased. */
function searchText(item: CatalogListItem): string {
  return [item.service, item.displayName, ...item.searchAliases].join(" ").toLowerCase();
}

/** A service whose only account is being reconnected still counts as connected. */
function isConnected({ accounts, builtIn }: CatalogListItem): boolean {
  return builtIn || accounts.active + accounts.reconnecting + accounts.expired > 0;
}

function byName(left: CatalogListItem, right: CatalogListItem): number {
  return Number(right.builtIn ?? false) - Number(left.builtIn ?? false) || left.displayName.localeCompare(right.displayName);
}

function catalogOf(item: CatalogListItem | undefined) {
  return item?.custom ? item.custom.kind === "mcp" ? "custom_mcp" : "custom_api" : "connectors";
}

/** Filter the Connected tab locally by name, service ID and description. */
function matchesQuery(card: CatalogListItem, query: string): boolean {
  const needle = query.toLowerCase();
  return [card.displayName, card.service, card.description ?? ""].some((text) => text.toLowerCase().includes(needle));
}

function catalogQuery(search: string): string {
  const current = new URLSearchParams(search);
  const next = new URLSearchParams();
  const q = current.get("q")?.trim() ?? "";
  const category = categoryParam(current.get("category"));
  if (q) next.set("q", q);
  if (category) next.set("category", category);
  if (sortParam(current.get("sort")) === "name") next.set("sort", "name");
  const tab = tabParam(current.get("tab"));
  if (tab !== "all") next.set("tab", tab);
  return next.toString();
}

function tabParam(value: string | null): CatalogTab {
  return value === "connected" || value === "mcp" ? value : "all";
}

function categoryParam(value: string | null): string | null {
  const id = value?.trim() ?? "";
  return /^[a-z0-9_]{1,64}$/.test(id) ? id : null;
}

function sortParam(value: string | null): CatalogSort {
  return value === "name" ? "name" : "popular";
}
