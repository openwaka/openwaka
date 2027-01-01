"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ChevronRight, GraduationCap, Package, Plug } from "lucide-react";
import { toast } from "sonner";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { localeTag } from "@/lib/locale";
import type { PluginServiceStatus } from "@/lib/api/plugin-service-status";
import type { pluginLimitations } from "@/lib/plugin-limitations";
import { openCatalogItem } from "@/lib/analytics/catalog-interactions";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { sendJson } from "@/lib/api/real-client";
import { pluginSkillHref } from "@/lib/use-skills";
import { pluginProviders } from "@/lib/skill-accounts";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Badge } from "./ui/badge";
import { RemovalImpact, type RemovalNotice } from "./plugin-removal";
import type { PluginRemoval } from "@/lib/api/plugin-removal";
import { PageLoadError } from "./page-header";
import { PluginStatus, PluginUpdates, type PluginCheck } from "./plugin-updates";
import { PluginServiceAction, type ServiceAdmin } from "./plugin-service-login";
import { PageSkeleton } from "./connector-accounts";
import { PluginExamples } from "./plugin-examples";
import { SkillAccounts } from "./skill-accounts";
import { SectionCount } from "./connector-shared";

type PackageInfo = {
  name: string; displayName?: string; description?: string; author?: string; version?: string; icon?: string; license?: string;
  privacyPolicyUrl?: string; termsOfServiceUrl?: string;
  skills: { name: string; description: string; connectors?: string[]; command?: string }[];
  connections: { name: string; domain: string; status?: PluginServiceStatus; teamName?: string; management?: ServiceAdmin }[];
};
type Limitations = ReturnType<typeof pluginLimitations>;
type Item = PackageInfo & {
  id: string; enabled: boolean; source: "github" | "zip"; installedAt: string; unsupported: Limitations;
  /** The entry of our list it was installed from, and whether that entry now names another commit. */
  listed?: string; newer?: boolean;
  update?: PluginCheck; github?: string; commit?: string; branch?: string | null; directory?: string; removing?: boolean;
};

export function usePluginCatalog(orgId: string | null, query: string) {
  const [revision, reload] = React.useReducer(n => n + 1, 0);
  const [data, setData] = React.useState<{ orgId: string; items: Item[] | null }>();
  React.useEffect(() => {
    if (!orgId) return;
    let active = true;
    void sendJson("/api/orgs/" + orgId + "/plugins/catalog", "GET").then(({ status, body }) => {
      if (active) setData({ orgId, items: status === 200 && Array.isArray(body.plugins) ? body.plugins : null });
    });
    return () => { active = false; };
  }, [orgId, revision]);
  const items = data?.orgId === orgId ? data.items : undefined;
  const needle = query.trim().toLowerCase();
  const visible = needle ? items?.filter(p => [p.name, p.displayName, p.author, p.description, ...p.skills.map(s => s.name),
    ...p.connections.flatMap(c => [c.name, c.domain])].join(" ").toLowerCase().includes(needle)) : items;
  return { orgId, items, visible, searching: !!needle, reload };
}

type Catalog = ReturnType<typeof usePluginCatalog>;
export const packageTitle = (item: PackageInfo) => item.displayName?.trim() || item.name;

function publisher(item: PackageInfo) {
  return [item.author, item.version && "v" + item.version].filter(Boolean).join(" · ");
}

export function PluginSummary({ item, compact, directory }: { item: PackageInfo | Item; compact?: boolean; directory?: boolean }) {
  const { t } = useLocale();
  return <span className="flex min-w-0 items-center gap-3 text-left [overflow-wrap:anywhere]">
    <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-border bg-muted/50">
      {item.icon ? <span aria-hidden className="size-8 bg-contain bg-center bg-no-repeat" style={{ backgroundImage: "url(" + item.icon + ")" }} /> : <Package className="size-5" aria-hidden />}
    </span>
    <span className="min-w-0">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
        {packageTitle(item)}{directory && <Badge variant="secondary">{t("pluginThirdParty")}</Badge>}
      </span>
      {compact && "source" in item && <>
        {item.description && <span className="my-1 line-clamp-2 text-2sm">{item.description}</span>}
        <span className="block truncate text-2sm text-muted-foreground">{[publisher(item), item.source === "github" ? "GitHub" : "ZIP"].filter(Boolean).join(" · ")}</span>
      </>}
      {(directory || compact) && "source" in item && <>
        {item.update && (compact || item.update.changed || item.update.failedAt) && <PluginStatus check={item.update} compact />}
        {item.newer && <span className="block text-2sm font-medium text-primary">{t("pluginListNewer")}</span>}
      </>}
      <span className="block text-2sm text-muted-foreground">{t(item.skills.length === 1 ? "pluginOneSkill" : "pluginSkills", { n: item.skills.length })} · {t("pluginServices", { n: item.connections.length })}</span>
    </span>
  </span>;
}

function PluginLink({ href, destination, children }: {
  href: string; destination: "privacy" | "terms" | "repository"; children: React.ReactNode;
}) {
  const { orgId } = useWorkbenchOrg();
  return <a href={href} target="_blank" rel="noopener noreferrer" className="block text-primary underline underline-offset-2"
    onClick={() => trackProductEvent("waka_plugin_link_clicked", { org_id: orgId, destination })}>{children}</a>;
}

function Policies({ item }: { item: PackageInfo }) {
  const { t } = useLocale();
  if (!item.privacyPolicyUrl && !item.termsOfServiceUrl) return null;
  const link = (href: string | undefined, label: string, kind: "privacy" | "terms") => href && (
    <PluginLink href={href} destination={kind}>
      {label}<span className="block text-2sm text-muted-foreground">{new URL(href).host}</span>
    </PluginLink>
  );
  return <div className="space-y-2">
    <h3 className="font-semibold">{t("pluginPublisher")}</h3>
    {link(item.privacyPolicyUrl, t("loginPrivacyLink"), "privacy")}
    {link(item.termsOfServiceUrl, t("loginTermsLink"), "terms")}
  </div>;
}

export function SkippedItems({ summary }: { summary: Limitations }) {
  const { t } = useLocale();
  return <>
    {summary.local > 0 && <p>{t("pluginLocal", { n: summary.local })}</p>}
    {summary.hooks && <p>{t("pluginHooks")}</p>}
    {summary.other > 0 && <p>{t("pluginSkipped", { n: summary.other })}</p>}
  </>;
}

function Source({ item, children }: { item: Item; children: React.ReactNode }) {
  const { t, locale } = useLocale();
  const repository = item.github && new URL(item.github).pathname.split("/").slice(1, 3).join("/");
  const directory = item.directory ? "/" + item.directory.split("/").map(encodeURIComponent).join("/") : "";
  return <aside className="space-y-3 text-sm [overflow-wrap:anywhere]">
    <h2 className="font-semibold">{t("pluginSource")}</h2>
    {publisher(item) && <p>{publisher(item)}</p>}
    {item.github ? <PluginLink href={item.github + directory} destination="repository">
      GitHub · {repository} · {item.commit?.slice(0, 8)}
    </PluginLink> : <p>{item.source === "github" ? "GitHub" : "ZIP"}</p>}
    <div className="space-y-1 text-muted-foreground">
      <p>{t("pluginInstalledOn", { date: new Date(item.installedAt).toLocaleDateString(localeTag(locale), { dateStyle: "medium" }) })}</p>
      {item.license && <p>{item.license}</p>}
      <p>{t("pluginUnverified")}</p>
    </div>
    <Policies item={item} />
    {children}
  </aside>;
}

function Unsupported({ summary }: { summary: Limitations }) {
  const { t } = useLocale();
  if (!summary.local && !summary.hooks && !summary.other && !summary.ignored) return null;
  return <div className="space-y-1">
    <h3 className="font-semibold">{t("pluginExcluded")}</h3>
    <SkippedItems summary={summary} />
    {summary.ignored > 0 && <p>{t("pluginUnusedFields", { n: summary.ignored })}</p>}
  </div>;
}

const serviceLabels = {
  review: "pluginServiceReview", off: "pluginServiceOff", enabled: "pluginServiceEnabled", paused: "pluginServicePaused",
  pending: "pluginServicePending", missing: "pluginServiceMissing", signIn: "pluginServiceSignIn",
} satisfies Record<PluginServiceStatus, TranslationKey>;

type Manage = { orgId: string; installationId: string; reload: () => void; onLogin?: () => void };

export function PluginConnections({ item, manage }: { item: PackageInfo; manage?: Manage }) {
  const { t } = useLocale();
  if (!item.connections.length) return null;
  return <div className="space-y-2">
    <h3 className="font-semibold">{t("pluginDomains")}</h3>
    <ul className="divide-y rounded-xl border">{item.connections.map(c => <li className="flex items-start gap-3 p-3" key={c.name}>
      <Plug className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">{c.name}</span>
          {c.status && <Badge variant="secondary">{t(serviceLabels[c.status])}</Badge>}
        </div>
        <div className="text-muted-foreground">{c.domain}</div>
        {c.teamName && c.teamName !== c.name && <p className="mt-1 text-2sm">{t("pluginServiceTeamName", { name: c.teamName })}</p>}
        {manage && c.management && c.status && <PluginServiceAction key={c.management.id} {...manage} service={c.management}
          status={c.status} name={c.name} domain={c.domain} />}
      </div>
    </li>)}</ul>
    {item.connections.some(c => c.status === "missing") && <p className="text-2sm">{t("pluginServiceSetup")}</p>}
    {!item.connections.some(c => c.status) && <p className="text-2sm text-muted-foreground">{t("pluginNoLogin")}</p>}
  </div>;
}

export function PluginContents({ item, manage, onRead, installation }: {
  installation?: string;
  onRead?: (index: number) => void;
  item: PackageInfo | Item; manage?: Manage;
}) {
  const { t } = useLocale();
  return <div className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
    {item.description && <p>{item.description}</p>}
    <PluginConnections item={item} manage={manage} />
    {!!item.skills.length && <div className="space-y-2">
      <h3 className="font-semibold">{t("skillsTitle")} · {item.skills.length}</h3>
      <ul className="divide-y rounded-xl border">{item.skills.map((skill, index) => {
        const summary = <>
          <GraduationCap className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{skill.name}</span>
            <span className="block text-muted-foreground">{skill.description}</span>
          </span>
        </>;
        return <li key={skill.name}>{onRead
          ? <button type="button" aria-haspopup="dialog" aria-label={t("pluginReadSkill", { name: skill.name })}
            onClick={() => onRead(index)}
            className="flex w-full cursor-pointer items-start gap-3 rounded-xl p-3 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring">
            {summary}<ChevronRight aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />
          </button>
          : installation ? <Link href={pluginSkillHref(installation, skill.name)} prefetch={false}
            className="flex items-start gap-3 rounded-xl p-3 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring">
            {summary}<ChevronRight aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />
          </Link> : <div className="flex items-start gap-3 p-3">{summary}</div>}</li>;
      })}</ul>
    </div>}
    {"unsupported" in item ? <Unsupported summary={item.unsupported} /> : <>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-2sm text-muted-foreground">
        {item.author && <span>{item.author}</span>}{item.version && <span>v{item.version}</span>}{item.license && <span>{item.license}</span>}
      </div>
      <Policies item={item} />
    </>}
  </div>;
}

export function InstalledPluginCard({ item, catalog, index, directory }: { item: Item; catalog: Catalog; index: number; directory?: boolean }) {
  const { t } = useLocale();
  const issue = item.connections.find(c => c.status && ["signIn", "review", "pending", "missing"].includes(c.status))?.status;
  return <Link href={"/connector?plugin=" + item.id}
    onNavigate={() => openCatalogItem("plugins", index, catalog.searching ? "search" : "browse", catalog.orgId)}
    className="flex min-h-[76px] min-w-0 cursor-default items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm transition-colors hover:bg-muted/50">
    <span className="min-w-0">
      <PluginSummary item={item} compact={!directory} directory={directory} />
      {directory && item.enabled && issue && <span className="ml-12 block text-2sm text-muted-foreground">{t(serviceLabels[issue])}</span>}
    </span>
    {item.enabled ? <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : <Badge variant="secondary">{t("skillsOff")}</Badge>}
  </Link>;
}

export function InstalledPlugins({ catalog }: { catalog: Catalog }) {
  const { t } = useLocale();
  if (catalog.items === null) return <PageLoadError message={t("pluginLoadFailed")} onRetry={catalog.reload} />;
  const { visible } = catalog;
  if (!visible?.length) return null;
  return <section aria-labelledby="installed-plugins" className="space-y-3">
    <div className="flex items-center gap-2">
      <h2 id="installed-plugins" className="text-md font-semibold text-foreground">{t("pluginInstalled")}</h2>
      <SectionCount count={visible.length} />
    </div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{visible.map((item, i) =>
      <InstalledPluginCard key={item.id} item={item} index={i} catalog={catalog} />)}
    </div>
  </section>;
}

function InstalledContents({ item, orgId, manage }: { item: Item; orgId: string; manage?: Manage }) {
  const available = item.enabled && !item.removing;
  const providers = pluginProviders(item.skills.flatMap(skill => skill.connectors ?? []));
  const active = item.connections.filter(connection => connection.status === "enabled");
  return <div className="min-w-0 space-y-5">
    <PluginContents item={item} manage={manage} installation={item.id} />
    {available && !!providers.length && <SkillAccounts plugin providers={providers} />}
    {available && (item.skills.length > 0 || active.length > 0) &&
      <PluginExamples orgId={orgId} service={active.find(c => c.domain === "mcp.shippo.com")?.domain} />}
  </div>;
}

export function PluginDetail({ catalog, id, orgId, admin, back, onRemoved }: {
  catalog: Catalog; id: string; orgId: string; admin: boolean; back: () => void; onRemoved: (notice: RemovalNotice) => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = React.useState(false);
  const [action, setAction] = React.useState<"enable" | "disable" | "remove">("remove");
  const [busy, setBusy] = React.useState(false);
  const failedNotice = React.useRef<string | number | null>(null);
  const [impact, setImpact] = React.useState<PluginRemoval | null>();
  const [attempt, retry] = React.useReducer(n => n + 1, 0);
  React.useEffect(() => {
    if (!admin || !open || action !== "remove") return;
    let active = true;
    void sendJson("/api/orgs/" + orgId + "/plugins/" + id + "/removal", "GET").then(({ status, body }) => {
      if (active) setImpact(status === 200 && body.revision ? body as PluginRemoval : null);
    });
    return () => { active = false; };
  }, [action, admin, attempt, id, open, orgId]);
  if (!catalog.items) return catalog.items === null ? <PageLoadError message={t("pluginLoadFailed")} onRetry={catalog.reload} /> : <PageSkeleton />;
  const item = catalog.items.find(p => p.id === id);
  const returnLink = <Button variant="ghost" size="sm" onClick={back}><ArrowLeft />{t("pluginDirectory")}</Button>;
  if (!item) return <div className="space-y-6">{returnLink}<p>{t("pluginUnavailable")}</p></div>;
  const title = packageTitle(item);
  const removing = action === "remove", enabling = action === "enable";
  function confirm(next: typeof action) {
    // An immediate retry can otherwise leave the error covering the new dialog or receipt.
    if (failedNotice.current !== null) {
      toast.dismiss(failedNotice.current);
      failedNotice.current = null;
    }
    // Keep the same title and action while the dialog animates out.
    setImpact(undefined);
    setAction(next);
    setOpen(true);
  }
  async function apply() {
    if (!open || busy || (removing && !impact)) return;
    setBusy(true);
    const url = "/api/orgs/" + orgId + "/plugins";
    const { status } = removing ? await sendJson(url, "DELETE", { id, revision: impact?.revision }) : await sendJson(url, "PATCH", { id, enabled: enabling });
    setBusy(false);
    setOpen(false);
    catalog.reload();
    if (status !== 200) {
      failedNotice.current = toast.error(t("pluginFailed"));
      return;
    }
    if (removing && impact) {
      onRemoved({ orgId, title, tasks: impact.tasks, incomplete: impact.incomplete });
      back();
      return;
    }
    toast.success(t(enabling ? "pluginEnabled" : "pluginDisabled", { name: title }));
  }
  return <div className="space-y-6">
    {returnLink}
    <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-6">
      {/* The phone bar says Integrations, so the plugin name still belongs here. */}
      <h1 className="flex min-w-0 flex-wrap items-center gap-3 text-2.5xl max-md:not-sr-only!"><PluginSummary item={item} />
        <Badge variant="secondary">{t("pluginThirdParty")}</Badge>
        {!item.enabled && <Badge variant="secondary">{t("skillsOff")}</Badge>}
      </h1>
      {admin && <div className="flex flex-wrap gap-2">
        {!item.removing && <Button variant={item.enabled ? "outline" : "default"} onClick={() => confirm(item.enabled ? "disable" : "enable")}>
          {t(item.enabled ? "pluginTurnOff" : "pluginTurnOn")}
        </Button>}
        <Button variant="outline" onClick={() => confirm("remove")}>{t("pluginRemove")}</Button>
      </div>}
    </div>
    <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_15rem]">
      <InstalledContents item={item} orgId={orgId} manage={admin ? { orgId, installationId: item.id, reload: catalog.reload } : undefined} />
      <Source item={item}>
        {!admin && (item.update || item.newer) && <section className="space-y-2 border-t pt-3">
          <h3 className="font-semibold">{t("pluginUpdates")}</h3>
          {item.update && <PluginStatus check={item.update} />}
          {item.newer && <p className="text-2sm">{t("pluginListNewer")}</p>}
        </section>}
        {admin && !item.removing && <PluginUpdates key={item.id} item={item} orgId={orgId} reload={catalog.reload} />}
      </Source>
    </div>
    {admin && <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
      <DialogContent className={removing
        ? "max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg"
        : "max-h-[85dvh] overflow-y-auto sm:max-w-lg"} showCloseButton={!busy}>
        <DialogHeader className={removing ? "max-h-[30dvh] overflow-y-auto px-4 pt-5 pb-3 sm:px-6" : undefined}>
          <DialogTitle className="pr-8 [overflow-wrap:anywhere]">{t(removing ? "pluginRemoveTitle" : enabling ? "pluginTurnOnTitle" : "pluginTurnOffTitle", { name: title })}</DialogTitle>
          <DialogDescription>{t(removing ? "pluginRemoveNote" : enabling ? "pluginTurnOnNote" : "pluginTurnOffNote")}</DialogDescription></DialogHeader>
        {removing ? <div className="overflow-y-auto px-4 py-1 sm:px-6">
          <RemovalImpact impact={impact} orgId={orgId} retry={() => { setImpact(undefined); retry(); }} />
        </div>
          : <p className="max-h-48 overflow-y-auto rounded-lg bg-muted p-3 [overflow-wrap:anywhere]">{item.skills.map(s => s.name).join(", ") || title}</p>}
        <DialogFooter className={removing ? "mt-3 flex-row justify-end border-t px-4 py-3 sm:px-6" : undefined}>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t("cancel")}</Button>
          <Button variant={removing ? "destructive" : "default"} disabled={busy || (removing && !impact)} onClick={apply}>
            {t(removing ? "pluginRemove" : enabling ? "pluginTurnOn" : "pluginTurnOff")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
