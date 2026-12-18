"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowDown,
  AtSign,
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
  ChartLine,
  ShieldCheck,
  Sparkles,
  Store,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";
import { errorCopyKey } from "@/lib/error-copy";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fetchConnectorCatalog } from "@/lib/api/real-client";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { useDemo } from "@/lib/state";
import { ServiceIcon, type CatalogCard, type ConnectionScope } from "@/components/connector-shared";
import { McpServerList, useMcpServers } from "@/components/mcp-servers";

type CatalogCategory = { id: string; displayName: string; count: number };
type CatalogSort = "popular" | "name";
type CatalogTab = "all" | "connected" | "mcp";
type AccountCounts = CatalogCard["accounts"];

/**
 * GET /api/orgs/:orgId/connectors: the whole visible catalog in one response, already in "popular" order.
 * Mirrors `CatalogList` in lib/api/catalog-connection.ts; search, filters, sorting and paging happen here.
 */
type CatalogListItem = {
  service: string;
  displayName: string;
  iconUrl: string | null;
  description: string | null;
  searchAliases: string[];
  categoryIds: string[];
  usage: number;
  accounts: AccountCounts & Partial<Record<ConnectionScope, AccountCounts>>;
};

type CatalogList = {
  runtime: "ready" | "unconfigured";
  canManage: boolean;
  categories: CatalogCategory[];
  services: CatalogListItem[];
};

function isCatalogList(value: unknown): value is CatalogList {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (row.runtime === "ready" || row.runtime === "unconfigured") && Array.isArray(row.services) && Array.isArray(row.categories);
}

const PAGE_SIZE = 12;

/** The last catalog read per team, so coming back to the page renders at once while a fresh read runs. */
const catalogCache = new Map<string, CatalogList>();

export function ConnectorView() {
  const { t } = useLocale();
  const { organizationId } = useDemo();
  const searchParams = useSearchParams();
  const [query, setQuery] = React.useState(() => searchParams.get("q") ?? "");
  const [page, setPage] = React.useState(() => positivePage(searchParams.get("page")));
  const [category, setCategory] = React.useState<string | null>(() => categoryParam(searchParams.get("category")));
  const [sort, setSort] = React.useState<CatalogSort>(() => sortParam(searchParams.get("sort")));
  const [tab, setTab] = React.useState<CatalogTab>(() => tabParam(searchParams.get("tab")));
  /** Kept here so the Filter & Sort card stays as the user left it across loading and tab switches. */
  const [filtersOpen, setFiltersOpen] = React.useState(true);
  const mcp = useMcpServers();
  const [loaded, setLoaded] = React.useState<{ orgId: string; list: CatalogList } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  /** Bumped by Retry to read the catalog again. */
  const [revision, setRevision] = React.useState(0);

  const catalog = organizationId ? (loaded?.orgId === organizationId ? loaded.list : catalogCache.get(organizationId) ?? null) : null;

  // One read per team (and per Retry); everything the user clicks afterwards is worked out from it here.
  React.useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    void fetchConnectorCatalog(organizationId).then((res) => {
      if (cancelled) return;
      if (res.status !== 200 || !isCatalogList(res.body)) {
        setError(typeof res.body?.error === "string" ? res.body.error : "request_failed");
        return;
      }
      catalogCache.set(organizationId, res.body);
      setError(null);
      setLoaded({ orgId: organizationId, list: res.body });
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
    if (page > 1) params.set("page", String(page));
    if (tab !== "all") params.set("tab", tab);
    const next = params.toString();
    if (next !== catalogQuery(window.location.search)) {
      window.history.replaceState(window.history.state, "", next ? `${window.location.pathname}?${next}` : window.location.pathname);
    }
  }, [category, page, query, sort, tab]);

  const initialLoading = !error && catalog === null;
  const trimmedQuery = query.trim();
  const categories = catalog?.categories ?? [];
  const catalogTotal = catalog ? catalog.services.length : null;
  const selectedCategory = category ? categories.find((item) => item.id === category) ?? null : null;

  const results = React.useMemo(() => {
    const needle = trimmedQuery.toLowerCase();
    const filtered = (catalog?.services ?? []).filter(
      (item) => (!category || item.categoryIds.includes(category)) && (!needle || searchText(item).includes(needle)),
    );
    // "Popular" is the order the server sends.
    return sort === "name" ? filtered.sort(byName) : filtered;
  }, [catalog, category, sort, trimmedQuery]);
  const connected = React.useMemo(() => (catalog?.services ?? []).filter((item) => hasAccounts(item.accounts)).sort(byName), [catalog]);
  const pageCount = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageServices = results.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  /** Reveal results only after their start has scrolled out of view; visible results must not jump. */
  const revealResults = () => {
    const section = document.getElementById("connector-all")?.closest("section");
    if (section && section.getBoundingClientRect().top < 0) section.scrollIntoView({ block: "start" });
  };
  const pickCategory = (next: string | null) => {
    setCategory(next);
    setPage(1);
    revealResults();
  };
  const pickSort = (next: CatalogSort) => {
    setSort(next);
    setPage(1);
    revealResults();
  };
  const changePage = (next: number) => {
    setPage(next);
    revealResults();
  };

  const filters = (
    <CatalogFilters
      open={filtersOpen}
      onOpenChange={setFiltersOpen}
      sort={sort}
      onSortChange={pickSort}
      categories={categories}
      total={catalogTotal}
      category={category}
      onCategoryChange={pickCategory}
    />
  );

  // Without the connector service there is no catalog to browse or filter; custom MCP servers still work.
  if (catalog?.runtime === "unconfigured") {
    return (
      <div className="space-y-8">
        <PageHeader title={t("connectorTitle")} description={t("connectorRuntimeMissing")} />
        <section aria-labelledby="connector-mcp" className="space-y-4">
          <h2 id="connector-mcp" className="text-base font-semibold text-foreground">{t("mcpTab")}</h2>
          <McpServerList query="" state={mcp} />
        </section>
      </div>
    );
  }

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(tabParam(typeof value === "string" ? value : null))} className="gap-0">
      <div className="mb-7">
        <PageHeader title={t("connectorTitle")} />
      </div>
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <TabsList className="max-w-full flex-wrap *:transition-colors group-data-[orientation=horizontal]/tabs:h-auto max-sm:w-full max-[24rem]:*:gap-1 max-[24rem]:*:px-1.5 max-[24rem]:*:text-[13px]">
          <TabsTrigger value="all">
            {t("connectorCategoryAll")}
            {initialLoading || catalogTotal === null ? null : <TabCount value={catalogTotal} />}
          </TabsTrigger>
          <TabsTrigger value="connected">
            {t("connectorSectionConnected")}
            {initialLoading ? null : <TabCount value={connected.length} />}
          </TabsTrigger>
          <TabsTrigger value="mcp">
            <span className="max-sm:sr-only">{t("mcpTab")}</span>
            <span aria-hidden className="sm:hidden">{t("mcpTabShort")}</span>
            {mcp.body ? <TabCount value={mcp.body.servers.length} /> : null}
          </TabsTrigger>
        </TabsList>
        <SearchInput
          wrapperClassName="sm:w-80"
          value={query}
          placeholder={t("connectorSearchPlaceholder")}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(1);
          }}
        />
      </div>

      <div className="space-y-10 pt-7">
        {/* Custom MCP servers do not come from the OOMOL catalog, so their tab never waits for it or shows its errors. */}
        {tab !== "mcp" && error ? (
          <PageLoadError message={`${t("connectorLoadError")} ${t(errorCopyKey(error))}`} onRetry={() => setRevision((value) => value + 1)} />
        ) : null}

        {initialLoading ? (
          tab === "mcp" ? null : tab === "all" ? (
            <div className={CATALOG_LAYOUT}>
              <div className={RESULTS_COLUMN}>
                <ConnectorSkeleton all={t("connectorSectionAll")} />
              </div>
              {filters}
            </div>
          ) : (
            <ConnectorSkeleton all={t("connectorSectionAll")} />
          )
        ) : (
          <>
            <TabsContent value="all" className={CATALOG_LAYOUT}>
              <div className={RESULTS_COLUMN}>
                <CatalogSection
                  id="connector-all"
                  title={selectedCategory ? categoryLabel(selectedCategory, t) : t("connectorSectionAll")}
                  count={results.length}
                  controls={results.length > PAGE_SIZE ? (
                    <nav aria-label={t("connectorPagination")} className="flex shrink-0 items-center gap-2">
                      <Button type="button" variant="outline" size="icon-sm" aria-label={t("connectorPagePrev")} disabled={currentPage <= 1} onClick={() => changePage(Math.max(1, currentPage - 1))}>
                        <ChevronLeft aria-hidden />
                      </Button>
                      <p aria-live="polite" className="text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">{t("connectorPageStatus", { page: currentPage, pages: pageCount })}</p>
                      <Button type="button" variant="outline" size="icon-sm" aria-label={t("connectorPageNext")} disabled={currentPage >= pageCount} onClick={() => changePage(currentPage + 1)}>
                        <ChevronRight aria-hidden />
                      </Button>
                    </nav>
                  ) : null}
                >
                  {catalog && pageServices.length === 0 ? (
                    <EmptyGrid>{t("connectorNoResults")}</EmptyGrid>
                  ) : (
                    <ServiceGrid services={pageServices} />
                  )}
                </CatalogSection>
              </div>
              {filters}
            </TabsContent>

            <TabsContent value="connected">
              <ConnectedServices services={connected} query={trimmedQuery} />
            </TabsContent>
          </>
        )}

        <TabsContent value="mcp">
          <McpServerList query={query} state={mcp} />
        </TabsContent>
      </div>
    </Tabs>
  );
}

function TabCount({ value }: { value: number }) {
  return (
    <span className="rounded-full bg-count px-[7px] py-px text-xs font-medium text-count-foreground tabular-nums max-[24rem]:px-1 [[data-active]_&]:bg-divider-subtle">
      {value}
    </span>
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

const CATEGORY_LABEL_KEYS: Record<string, TranslationKey> = {
  cross_border_ecommerce: "connectorCatEcommerce",
  marketing: "connectorCatMarketing",
  social: "connectorCatSocial",
  finance: "connectorCatFinance",
  data: "connectorCatData",
  productivity: "connectorCatProductivity",
  communication: "connectorCatCommunication",
  documents: "connectorCatDocuments",
  ai: "connectorCatAi",
  storage: "connectorCatStorage",
  design_media: "connectorCatDesignMedia",
  location: "connectorCatLocation",
  developer_tools: "connectorCatDeveloperTools",
  security: "connectorCatSecurity",
};

/** OOMOL supplies English category names. Localize known categories and use OOMOL's name for new ones. */
function categoryLabel(category: { id: string; displayName: string }, t: (key: TranslationKey) => string): string {
  const key = CATEGORY_LABEL_KEYS[category.id];
  return key ? t(key) : category.displayName;
}

/**
 * The design's filter column: Filter & Sort, then the categories with how many services each can connect.
 * It sits beside the results while two cards fit next to it, and wraps below them otherwise.
 */
function CatalogFilters({
  open,
  onOpenChange,
  sort,
  onSortChange,
  categories,
  total,
  category,
  onCategoryChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  sort: CatalogSort;
  onSortChange: (next: CatalogSort) => void;
  categories: CatalogCategory[];
  total: number | null;
  category: string | null;
  onCategoryChange: (next: string | null) => void;
}) {
  const { t } = useLocale();
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <aside aria-label={t("connectorFilters")} className="flex max-w-[280px] min-w-0 flex-[1_1_240px] flex-col gap-4 max-md:max-w-none md:sticky md:top-6">
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="connector-sort-panel"
          onClick={() => onOpenChange(!open)}
          className="flex min-h-[50px] w-full items-center justify-between gap-2 px-4 text-left text-[15px] font-medium rounded-xl text-foreground outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
        >
          {t("connectorFilterSort")}
          <Chevron className="size-[17px] shrink-0" strokeWidth={1.7} aria-hidden />
        </button>
        {open ? (
          <div id="connector-sort-panel" className="border-t border-divider-subtle p-3">
            <div className="flex min-h-11 items-center justify-between gap-2 bg-muted pr-1 pl-3">
              <label htmlFor="connector-sort" className="text-sm text-muted-foreground">
                {t("connectorSort")}
              </label>
              <Select value={sort} onValueChange={(next) => onSortChange(next === "name" ? "name" : "popular")}>
                <SelectTrigger
                  id="connector-sort"
                  aria-label={t("connectorSort")}
                  className="border-transparent bg-transparent px-2 text-foreground hover:border-transparent data-[size=default]:h-10 dark:bg-transparent dark:hover:bg-transparent"
                >
                  <SelectValue>{(value) => t(value === "name" ? "connectorSortName" : "connectorSortPopular")}</SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false} align="end">
                  <SelectItem value="popular">{t("connectorSortPopular")}</SelectItem>
                  <SelectItem value="name">{t("connectorSortName")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        ) : null}
      </div>
      {categories.length > 0 ? (
        <CategoryList categories={categories} total={total} value={category} onChange={onCategoryChange} />
      ) : null}
    </aside>
  );
}

function CategoryList({
  categories,
  total,
  value,
  onChange,
}: {
  categories: CatalogCategory[];
  total: number | null;
  value: string | null;
  onChange: (next: string | null) => void;
}) {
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
      // Adjust only the category container's own scrollTop so mobile selections never override page scroll back to results.
      const elRect = el.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      if (activeRect.top < elRect.top) el.scrollTop -= elRect.top - activeRect.top;
      else if (activeRect.bottom > elRect.bottom) el.scrollTop += activeRect.bottom - elRect.bottom;
    }
    syncScrollHint();
  }, [value, categories.length, syncScrollHint]);

  const rows: { id: string | null; label: string; count: number | null; Icon: LucideIcon }[] = [
    { id: null, label: t("connectorSectionAll"), count: total, Icon: LayoutGrid },
    ...categories.map((item) => ({ id: item.id, label: categoryLabel(item, t), count: item.count, Icon: CATEGORY_ICONS[item.id] ?? LayoutGrid })),
  ];
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <h2 className="border-b border-divider-subtle px-4 py-[15px] text-[15px] font-medium text-foreground">{t("connectorCategoriesTitle")}</h2>
      <div className="relative">
        <div
          ref={listRef}
          data-testid="connector-category-list"
          onScroll={syncScrollHint}
          className="flex max-h-[min(420px,calc(100dvh-280px))] flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain p-2 max-md:max-h-[320px]"
        >
          {rows.map(({ id, label, count, Icon }) => {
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
    </div>
  );
}

function CatalogSection({ id, title, count, controls, children }: { id: string; title: string; count?: number; controls?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="scroll-mt-12 space-y-3.5 md:scroll-mt-0" aria-labelledby={id}>
      <div className={cn("flex min-h-8 flex-wrap items-center justify-between gap-3", controls && "sticky top-12 z-10 bg-background py-3 md:top-0")}>
        <div className="flex min-w-0 items-center gap-2">
          <h2 id={id} className="scroll-mt-16 text-[20px] font-semibold tracking-[-0.01em] text-foreground md:scroll-mt-4">
            {title}
          </h2>
          {count === undefined ? null : (
            <span className="rounded-full bg-accent px-2 py-px text-xs font-medium text-count-foreground tabular-nums">{count}</span>
          )}
        </div>
        {controls}
      </div>
      {children}
    </section>
  );
}

function EmptyGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-input bg-card px-6 py-11 text-center text-[15px] font-medium text-foreground">
      {children}
    </div>
  );
}

/** The initial catalog uses the same card geometry as the loaded results. */
function ConnectorSkeleton({ all }: { all: string }) {
  return (
    <div aria-busy="true" className="space-y-10">
      <CatalogSection id="connector-all-loading" title={all}>
        <div aria-hidden className={GRID_CLASS}>
          {Array.from({ length: 12 }, (_, index) => (
            <div key={index} className="flex min-h-[76px] items-center gap-3.5 rounded-xl border border-border bg-card px-4 py-3.5">
              <Skeleton className="size-[38px] shrink-0" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-3 w-36 max-w-full" />
              </div>
            </div>
          ))}
        </div>
      </CatalogSection>
    </div>
  );
}

const GRID_CLASS = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-3";
/** The results keep room for two 280px cards (2 × 280 + 12) before the filter column wraps below them. */
const CATALOG_LAYOUT = "flex flex-wrap items-start gap-8";
const RESULTS_COLUMN = "min-w-0 flex-[999_1_572px]";

export function ConnectedServices({ services, query }: { services: CatalogListItem[]; query: string }) {
  const { t } = useLocale();
  const visible = query ? services.filter((item) => matchesQuery(item, query)) : services;
  if (!visible.length) return <EmptyGrid>{t(query ? "connectorNoResults" : "connectorConnectedEmpty")}</EmptyGrid>;

  // A cached catalog from before scope counts cannot safely assign services to either section.
  if (visible.some(({ accounts }) => !accounts.team || !accounts.personal)) return <ServiceGrid services={visible} />;

  const team = visible.filter(({ accounts }) => hasAccounts(accounts.team));
  const personal = visible.filter(({ accounts }) => hasAccounts(accounts.personal));
  return (
    <div className="space-y-8">
      {team.length > 0 ? (
        <CatalogSection
          id="connector-team"
          title={t("scopeTeam")}
          count={team.length}
          controls={personal.length > 0 ? (
            <a href="#connector-personal" className="inline-flex items-center gap-2 rounded-sm text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              {t("connectorScopePersonal")}
              <TabCount value={personal.length} />
              <ArrowDown className="size-4" aria-hidden />
            </a>
          ) : null}
        >
          <ServiceGrid services={team} scope="team" />
        </CatalogSection>
      ) : null}
      {personal.length > 0 ? (
        <CatalogSection id="connector-personal" title={t("connectorScopePersonal")} count={personal.length}>
          <ServiceGrid services={personal} scope="personal" />
        </CatalogSection>
      ) : null}
    </div>
  );
}

export function ServiceGrid({ services, scope }: { services: CatalogListItem[]; scope?: ConnectionScope }) {
  return (
    <div className={GRID_CLASS}>
      {services.map((service) => (
        <ServiceCard key={service.service} service={service} scope={scope} />
      ))}
    </div>
  );
}

/** Keep the service name on its own row; metadata and account state share the second. */
function ServiceCard({ service, scope }: { service: CatalogListItem; scope?: ConnectionScope }) {
  const description = service.description?.trim();
  return (
    <Link
      href={`/connector/${encodeURIComponent(service.service)}`}
      className="flex min-h-[76px] min-w-0 items-center gap-3.5 rounded-xl border border-border bg-card px-4 py-3.5 text-left transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:hover:bg-accent"
    >
      <ServiceIcon name={service.displayName} url={service.iconUrl} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span title={service.displayName} className="truncate text-[15px] font-medium text-foreground">{service.displayName}</span>
        <span className="flex min-w-0 items-center gap-2">
          <span title={description} className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{description}</span>
          <AccountState accounts={service.accounts} scope={scope} />
        </span>
      </span>
    </Link>
  );
}

function AccountState({ accounts, scope }: { accounts: CatalogListItem["accounts"]; scope?: ConnectionScope }) {
  const { t } = useLocale();
  const { active, expired, reconnecting } = scope ? accounts[scope] ?? accounts : accounts;
  if (active > 0) {
    const team = scope === "personal" ? 0 : accounts.team?.active;
    const personal = scope === "team" ? 0 : accounts.personal?.active;
    const label = team === undefined || personal === undefined
      ? t("connectorAccountsActive", { count: active })
      : [
          team > 0 && t("connectorAccountsTeam", { count: team }),
          personal > 0 && t(personal === 1 ? "connectorAccountsPersonalOne" : "connectorAccountsPersonal", { count: personal }),
        ].filter(Boolean).join(" · ");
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
function hasAccounts(counts: AccountCounts | undefined): boolean {
  return !!counts && counts.active + counts.reconnecting + counts.expired > 0;
}

function byName(left: CatalogListItem, right: CatalogListItem): number {
  return left.displayName.localeCompare(right.displayName);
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
  const page = positivePage(current.get("page"));
  if (q) next.set("q", q);
  if (category) next.set("category", category);
  if (sortParam(current.get("sort")) === "name") next.set("sort", "name");
  if (page > 1) next.set("page", String(page));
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

function positivePage(value: string | null): number {
  const page = Number(value ?? "1");
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function sortParam(value: string | null): CatalogSort {
  return value === "name" ? "name" : "popular";
}
