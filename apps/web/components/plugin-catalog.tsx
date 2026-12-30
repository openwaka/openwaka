"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ChevronRight, GraduationCap, Package, Plug } from "lucide-react";
import { toast } from "sonner";
import { useLocale } from "@/lib/i18n";
import { openCatalogItem } from "@/lib/analytics/catalog-interactions";
import { sendJson } from "@/lib/api/real-client";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Badge } from "./ui/badge";
import { PageLoadError } from "./page-header";
import { PageSkeleton } from "./connector-accounts";

type PackageInfo = {
  name: string; displayName?: string; description?: string; author?: string; version?: string; icon?: string; license?: string;
  skills: { name: string; description: string }[];
  connections: { name: string; domain: string }[];
};
type Item = PackageInfo & { id: string; enabled: boolean; github?: string; commit?: string; removing?: boolean };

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
  const visible = needle ? items?.filter(p => [p.name, p.displayName, p.description, ...p.skills.map(s => s.name),
    ...p.connections.flatMap(c => [c.name, c.domain])].join(" ").toLowerCase().includes(needle)) : items;
  return { orgId, items, visible, searching: !!needle, reload };
}

type Catalog = ReturnType<typeof usePluginCatalog>;
export const packageTitle = (item: PackageInfo) => item.displayName?.trim() || item.name;

export function PluginSummary({ item }: { item: PackageInfo }) {
  const { t } = useLocale();
  return <span className="flex min-w-0 items-center gap-3 text-left [overflow-wrap:anywhere]">
    <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-border bg-muted/50">
      {item.icon ? <span aria-hidden className="size-8 bg-contain bg-center bg-no-repeat" style={{ backgroundImage: "url(" + item.icon + ")" }} /> : <Package className="size-5" aria-hidden />}
    </span>
    <span className="min-w-0">
      <span className="block font-medium">{packageTitle(item)}</span>
      <span className="block text-2sm text-muted-foreground">{t(item.skills.length === 1 ? "pluginOneSkill" : "pluginSkills", { n: item.skills.length })} · {t("pluginServices", { n: item.connections.length })}</span>
    </span>
  </span>;
}

export function PluginContents({ item }: { item: PackageInfo }) {
  const { t } = useLocale();
  return <div className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
    {item.description && <p>{item.description}</p>}
    {!!item.connections.length && <div className="space-y-2">
      <h3 className="font-semibold">{t("pluginDomains")}</h3>
      <ul className="divide-y rounded-xl border">{item.connections.map(c => <li className="flex items-start gap-3 p-3" key={c.name}>
        <Plug className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div><div className="font-medium">{c.name}</div><div className="text-muted-foreground">{c.domain}</div></div>
      </li>)}</ul>
      <p className="text-2sm text-muted-foreground">{t("pluginNoLogin")}</p>
    </div>}
    {!!item.skills.length && <div className="space-y-2">
      <h3 className="font-semibold">{t("skillsTitle")} · {item.skills.length}</h3>
      <ul className="divide-y rounded-xl border">{item.skills.map(s => <li className="flex items-start gap-3 p-3" key={s.name}>
        <GraduationCap className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div><div className="font-medium">{s.name}</div><div className="text-muted-foreground">{s.description}</div></div>
      </li>)}</ul>
    </div>}
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-2sm text-muted-foreground">
      {item.author && <span>{item.author}</span>}{item.version && <span>v{item.version}</span>}{item.license && <span>{item.license}</span>}
    </div>
  </div>;
}

export function InstalledPlugins({ catalog }: { catalog: Catalog }) {
  const { t } = useLocale();
  if (catalog.items === null) return <PageLoadError message={t("pluginLoadFailed")} onRetry={catalog.reload} />;
  const { visible } = catalog;
  if (!visible?.length) return null;
  return <section aria-labelledby="installed-plugins" className="space-y-3">
    <h2 id="installed-plugins" className="text-md font-semibold">{t("pluginInstalled")} · {visible.length}</h2>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{visible.map((item, i) =>
      <Link key={item.id} href={"/connector?plugin=" + item.id}
        onNavigate={() => openCatalogItem("plugins", i, catalog.searching ? "search" : "browse", catalog.orgId)}
        className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card p-4 text-sm transition-colors hover:bg-muted/50">
        <PluginSummary item={item} />
        {item.enabled ? <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : <Badge variant="secondary">{t("skillsOff")}</Badge>}
      </Link>)}
    </div>
  </section>;
}

export function PluginDetail({ catalog, id, orgId, admin, back }: {
  catalog: Catalog; id: string; orgId: string; admin: boolean; back: () => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = React.useState(false);
  const [action, setAction] = React.useState<"enable" | "disable" | "remove">("remove");
  const [busy, setBusy] = React.useState(false);
  if (!catalog.items) return catalog.items === null ? <PageLoadError message={t("pluginLoadFailed")} onRetry={catalog.reload} /> : <PageSkeleton />;
  const item = catalog.items.find(p => p.id === id);
  const returnLink = <Button variant="ghost" size="sm" onClick={back}><ArrowLeft />{t("connectorTitle")}</Button>;
  if (!item) return <div className="space-y-6">{returnLink}<p>{t("pluginUnavailable")}</p></div>;
  const title = packageTitle(item);
  const removing = action === "remove", enabling = action === "enable";
  function confirm(next: typeof action) {
    // Keep the same title and action while the dialog animates out.
    setAction(next);
    setOpen(true);
  }
  async function apply() {
    if (!open || busy) return;
    setBusy(true);
    const url = "/api/orgs/" + orgId + "/plugins";
    const { status } = removing ? await sendJson(url, "DELETE", { id }) : await sendJson(url, "PATCH", { id, enabled: enabling });
    setBusy(false);
    setOpen(false);
    catalog.reload();
    if (status !== 200) return toast.error(t("pluginFailed"));
    if (removing) back();
    toast.success(t(removing ? "pluginRemoved" : enabling ? "pluginEnabled" : "pluginDisabled", { name: title }));
  }
  return <div className="space-y-6">
    {returnLink}
    <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-6">
      <h1 className="flex flex-wrap items-center gap-3 text-2.5xl"><PluginSummary item={item} />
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
      <PluginContents item={item} />
      <aside className="space-y-3 text-sm [overflow-wrap:anywhere]">
        <h2 className="font-semibold">{t("pluginSource")}</h2>
        <p className="text-muted-foreground">{t("pluginUnverified")}</p>
        {admin && item.github && <a className="text-primary underline" href={item.github} target="_blank" rel="noreferrer">GitHub · {item.commit?.slice(0, 8)}</a>}
      </aside>
    </div>
    {admin && <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg" showCloseButton={!busy}>
        <DialogHeader><DialogTitle className="pr-8 [overflow-wrap:anywhere]">{t(removing ? "pluginRemoveTitle" : enabling ? "pluginTurnOnTitle" : "pluginTurnOffTitle", { name: title })}</DialogTitle>
          <DialogDescription>{t(removing ? "pluginRemoveNote" : enabling ? "pluginTurnOnNote" : "pluginTurnOffNote")}</DialogDescription></DialogHeader>
        <p className="max-h-48 overflow-y-auto rounded-lg bg-muted p-3 [overflow-wrap:anywhere]">{item.skills.map(s => s.name).join(", ") || title}</p>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t("cancel")}</Button>
          <Button variant={removing ? "destructive" : "default"} disabled={busy} onClick={apply}>
            {t(removing ? "pluginRemove" : enabling ? "pluginTurnOn" : "pluginTurnOff")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
