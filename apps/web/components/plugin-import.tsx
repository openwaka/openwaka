"use client";

import * as React from "react";
import { Info, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import type { previewPlugins } from "@/lib/api/plugin-preview";
import { inspectPluginSource } from "@/lib/api/real-client";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { openCatalogItem } from "@/lib/analytics/catalog-interactions";
import { SkillUploadDialog } from "./skill-upload-dialog";
import { Markdown } from "./markdown";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { pluginLimitations } from "@/lib/plugin-limitations";
import { packageTitle, PluginConnections, PluginContents, PluginSummary, SkippedItems, usePluginCatalog } from "./plugin-catalog";

type Preview = Awaited<ReturnType<typeof previewPlugins>>;
type Choice = Extract<Preview["plugins"][number], { ok: true }> & { fingerprint: string };
type Result = { kind: Preview["kind"]; plugins: (Choice | { directory: string; ok: false; error: string })[];
  next?: number; total: number; github?: string; commit?: string; branch?: string | null; listed?: string; zip?: File };
type Source = Pick<Result, "github" | "commit" | "branch" | "listed" | "zip">;

type Reading = {
  item: Choice; index: number; skill: Choice["skills"][number];
  content?: { text: string; instructions: string };
  error?: TranslationKey;
};

function sourceForm(source: Source) {
  const form = new FormData();
  // The server takes the repository, folder and commit from its own list.
  if (source.listed) {
    form.set("listed", source.listed);
    return form;
  }
  if (source.zip) form.set("zip", source.zip);
  if (source.github) form.set("github", source.github);
  if (source.commit) form.set("commit", source.commit);
  if (source.branch !== undefined) form.set("branch", source.branch ?? "");
  return form;
}

function failure(code: unknown, listed = false): TranslationKey {
  switch (code) {
    case "rate_limit": return "pluginGitHubBusy";
    case "too_large": return "pluginZipLimit";
    case "source": return listed ? "pluginListFailed" : "pluginRepoError";
    case "team_limit": return "pluginTeamLimit";
    case "already_installed": return "pluginDuplicate";
    case "conflict": case "preview_changed": return "pluginChanged";
    case "invalid_input": return "pluginBadZip";
    default: return "pluginFailed";
  }
}

function invalidPackage(error: string): TranslationKey {
  if (error.includes("$schema")) return "pluginUnsupported";
  if (error === "No supported skills or services.") return "pluginNoContents";
  if (error.includes("exceeds 1 MB") || error.startsWith("A plugin may contain")) return "pluginPackageLimits";
  return "pluginInvalid";
}

function Warnings({ item }: { item: Choice }) {
  const { t } = useLocale();
  return <div className="space-y-1 text-2sm text-muted-foreground [overflow-wrap:anywhere]">
    <SkippedItems summary={pluginLimitations(item)} />
    {item.scripts.length > 0 && <p>{t("pluginScripts", { n: item.scripts.length })}</p>}
    {item.ignored.length > 0 && <p>{t("pluginIgnored", { fields: item.ignored.join(", ") })}</p>}
  </div>;
}

/** With `listed`, the dialog opens on the preview of that plugin from our list. */
export function PluginImport({ orgId, listed, close, reload }: { orgId: string; listed?: string; close: () => void; reload: () => void }) {
  const { t } = useLocale();
  const input = React.useRef<HTMLInputElement>(null);
  const [github, setGithub] = React.useState("");
  const [result, setResult] = React.useState<Result>();
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(!!listed);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [installed, setInstalled] = React.useState<string[]>([]);
  const [serviceIds, setServiceIds] = React.useState<string[]>([]);
  const [setup, setSetup] = React.useState(false);
  const [reading, setReading] = React.useState<Reading>();
  const multiple = !!result && result.total > 1;
  const picked = result?.plugins.filter((p): p is Choice => p.ok && selected.includes(p.directory)) ?? [];
  async function preview(source: Source, offset = 0) {
    if (busy) return;
    setError("");
    if (source.zip && source.zip.size > 4 * 1024 * 1024) return setError(t("pluginZipLimit"));
    setBusy(true);
    await load(source, offset);
  }

  async function load(source: Source, offset = 0) {
    const form = sourceForm(source);
    form.set("offset", String(offset));
    const { status, body } = await inspectPluginSource(orgId, form);
    setBusy(false);
    if (status !== 200 || !Array.isArray(body.plugins)) return setError(t(failure(body.error ?? (listed && "source"), !!listed)));
    const page = body as unknown as Result;
    setResult({ ...page, zip: source.zip, plugins: offset && result ? [...result.plugins, ...page.plugins] : page.plugins });
    if (!offset) setSelected(page.total === 1 && page.plugins[0]?.ok ? [page.plugins[0].directory] : []);
  }

  const start = React.useEffectEvent(() => { if (listed) void load({ listed }); });
  React.useEffect(() => start(), []);

  async function readSkill(item: Choice, index: number) {
    if (busy || !result) return;
    openCatalogItem("skills", index, "plugin_preview", orgId);
    const skill = item.skills[index];
    const pending = { item, index, skill };
    setReading(pending);
    const form = sourceForm(result);
    form.set("directory", item.directory);
    form.set("fingerprint", item.fingerprint);
    form.set("skill", skill.name);
    const { status, body } = await inspectPluginSource(orgId, form);
    const { text, instructions } = body;
    // Closing this reader or opening a different skill supersedes the pending response.
    setReading(current => current !== pending ? current
      : status === 200 && typeof text === "string" && typeof instructions === "string"
        ? { ...pending, content: { text, instructions } }
        : { ...pending, error: body.error === "rate_limit" || body.error === "preview_changed" ? failure(body.error) : "pluginSkillFailed" });
  }

  async function install() {
    if (busy || !result || !picked.length) return;
    setBusy(true);
    setError("");
    // A retry only submits the remaining packages. Keep earlier successes in this preview.
    const services = [...serviceIds];
    for (const item of picked) {
      const form = sourceForm(result);
      form.set("directory", item.directory);
      form.set("fingerprint", item.fingerprint);
      const { status, body } = await inspectPluginSource(orgId, form, true);
      if (status !== 201) {
        setServiceIds(services);
        setError(packageTitle(item) + " · " + t(failure(body.error, !!listed)));
        setBusy(false);
        reload();
        return;
      }
      const saved = body.plugin;
      if (item.connections.length && saved && typeof saved === "object" && "id" in saved && typeof saved.id === "string") {
        services.push(saved.id);
      }
      setInstalled(ids => [...ids, item.directory]);
      setSelected(ids => ids.filter(id => id !== item.directory));
    }
    if (services.length) {
      setBusy(false);
      setServiceIds(services);
      setSetup(true);
      return;
    }
    toast.success(t("pluginSuccess", { n: picked.length }));
    reload();
    close();
  }
  function back() {
    setResult(undefined);
    setInstalled([]);
    setServiceIds([]);
    setError("");
  }

  if (setup) return <InstalledServices orgId={orgId} ids={serviceIds} close={() => { reload(); close(); }} />;
  if (!listed && result?.kind === "skills") {
    // Keep the selected ZIP or the inspected Git revision. Never follow a moving branch here.
    const source = result.zip ? { zip: result.zip }
      : result.github && result.commit ? { github: result.github, commit: result.commit } : null;
    if (source) return <SkillUploadDialog open onOpenChange={open => { if (!open) close(); }} plugin={{ source, back }} />;
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 transition-none sm:max-w-xl" showCloseButton={!busy}
      style={reading ? { visibility: "hidden" } : undefined}>
      <DialogHeader className="min-w-0 px-6 pt-6 pr-12 pb-4 text-left">
        <DialogTitle className="[overflow-wrap:anywhere]">{!result ? t(listed ? "pluginReview" : "pluginImport") : multiple ? t("pluginFound", { n: result.total }) : t("pluginReview")}</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">{result?.github || result?.zip?.name || t("pluginReadOnly")}</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-4 overflow-y-auto px-6 pb-5 text-sm [overflow-wrap:anywhere]" aria-busy={busy}>
        {!result && listed ? busy && <p role="status">{t("pluginReading")}</p> : !result ? <>
          <form className="space-y-2" onSubmit={e => { e.preventDefault(); void preview({ github: github.trim() }); }}>
            <label className="font-medium" htmlFor="plugin-url">{t("skillsGitHubUrl")}</label>
            <div className="flex flex-wrap gap-2">
              <Input id="plugin-url" className="min-w-0 flex-1 basis-48" value={github} type="url" required disabled={busy}
                placeholder="https://github.com/…" onChange={e => setGithub(e.target.value)} />
              <Button type="submit" disabled={busy || !github.trim()}>{t("pluginPreview")}</Button>
            </div>
          </form>
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-5 text-center"
            onDragOver={e => e.preventDefault()} onDrop={e => {
              e.preventDefault();
              if (e.dataTransfer.files.length !== 1) return setError(t("pluginBadZip"));
              void preview({ zip: e.dataTransfer.files[0] });
            }}>
            <Upload className="size-5 text-muted-foreground" aria-hidden />
            <p>{t("pluginDrop")}</p>
            <input type="file" ref={input} accept=".zip" hidden onChange={e => {
              const zip = e.target.files?.[0];
              e.target.value = "";
              if (zip) void preview({ zip });
            }} />
            <Button variant="outline" onClick={() => input.current?.click()} disabled={busy}>{t("skillsChooseZip")}</Button>
          </div>
        </> : result.kind !== "plugins" ? <div className="space-y-2 text-sm">
          <p className="font-medium">{t("pluginNone")}</p>
          {!listed && <>
            <p>{t(result.zip ? "pluginEmptyZip" : "pluginEmptyGitHub")}</p>
            <p className="text-muted-foreground">{t("pluginEmptyCustom", { menu: t("pluginDirectoryAdd"), mcp: t("customServer") })}</p>
          </>}
        </div> : <>
          <p className="flex gap-2 rounded-xl bg-muted p-3 text-2sm"><Info className="mt-0.5 size-4 shrink-0" />{t("pluginNotice")}</p>
          {result.github && result.branch !== undefined && <p className="text-2sm text-muted-foreground">
            {result.branch ? t("pluginBranch", { name: result.branch }) : t(listed ? "pluginListPinned" : "pluginPinned")}
          </p>}
          {result.plugins.map(item => {
            if (!item.ok) return <div key={item.directory} className="rounded-xl border border-destructive/30 p-3 text-destructive">
              {multiple && <strong>{item.directory} </strong>}{t(invalidPackage(item.error))}
            </div>;
            const done = installed.includes(item.directory);
            const checked = selected.includes(item.directory);
            const contents = <PluginContents item={item} onRead={busy ? undefined : i => void readSkill(item, i)} />;
            return <section key={item.directory} className={"space-y-3 rounded-xl border p-3 " + (checked && multiple ? "border-primary/40 bg-primary/5" : "")}>
              <label className="flex items-center gap-3">
                {multiple && <input type="checkbox" className="size-4 shrink-0 accent-primary" aria-label={packageTitle(item)}
                  disabled={busy || done} checked={checked || done}
                  onChange={() => setSelected(ids => checked ? ids.filter(id => id !== item.directory) : [...ids, item.directory])} />}
                <PluginSummary item={item} />
                {done && <span className="ml-auto text-2sm">{t("pluginComplete")}</span>}
              </label>
              {multiple && <p className="wrap-anywhere text-2sm text-muted-foreground">{[item.directory, ...item.connections.map(c => c.domain)].filter(Boolean).join(" · ")}</p>}
              <Warnings item={item} />
              {multiple ? <>
                <details className="peer"><summary className="cursor-pointer text-primary">{t("pluginInspect")}</summary>{contents}</details>
                {item.connections.length > 0 && <p className="text-2sm text-muted-foreground peer-open:hidden">{t("pluginNoLogin")}</p>}
              </> : contents}
            </section>;
          })}
          {result.next !== undefined && <Button variant="outline" disabled={busy} onClick={() => preview(result, result.next)}>{t("pluginMore")}</Button>}
        </>}
      </div>
      <div className="min-w-0 space-y-2 border-t px-6 py-4">
        {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error}</p>}
        <DialogFooter className="flex-wrap">
          {busy && <Loader2 className="size-4 animate-spin self-center" aria-hidden />}
          <Button variant="ghost" disabled={busy} onClick={() => {
            if (!result || listed) return close();
            back();
          }}>{t(result && !listed ? "pluginBack" : "cancel")}</Button>
          {listed && error && <Button variant="outline" disabled={busy} onClick={() => preview({ listed })}>{t("retry")}</Button>}
          {result?.plugins.some(p => p.ok) && <Button disabled={busy || !picked.length} onClick={install}>
            {t(multiple ? "pluginInstallSelected" : "pluginInstall")}
          </Button>}
        </DialogFooter>
      </div>
      {reading && <Dialog open onOpenChange={open => { if (!open) setReading(undefined); }}>
        <DialogContent className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-[760px]">
          <DialogHeader className="min-w-0 px-5 pt-5 pr-12 pb-4 text-left [overflow-wrap:anywhere] sm:px-6 sm:pt-6 sm:pr-12">
            <DialogTitle className="max-h-[12dvh] overflow-auto">{reading.skill.name}</DialogTitle>
            <DialogDescription className="max-h-[12dvh] overflow-auto">{t("pluginSkillFrom", { name: packageTitle(reading.item) })}</DialogDescription>
            <p className="mt-2 flex items-start gap-2 rounded-lg bg-muted p-3 text-2sm">
              <Info aria-hidden className="mt-0.5 size-4 shrink-0" />{t("pluginSkillLanguage")}
            </p>
          </DialogHeader>
          <div className="mx-5 min-w-0 overflow-auto rounded-xl border p-4 [overflow-wrap:anywhere] sm:mx-6 sm:p-5" tabIndex={0}>
            {reading.content ? <>
              <p className="mb-6 text-md leading-6 text-muted-foreground">{reading.skill.description}</p>
              <Markdown variant="document" inert source={reading.content.instructions} className="[&>:first-child]:mt-0" />
              <details className="mt-5 border-t pt-4">
                <summary className="cursor-pointer font-medium text-primary">{t("pluginSkillOriginal")}</summary>
                <pre className="mt-3 font-mono text-2sm whitespace-pre-wrap">{reading.content.text}</pre>
              </details>
            </> : reading.error ? <div className="space-y-3">
              <p role="alert">{t(reading.error)}</p>
              {reading.error !== "pluginChanged" && <Button variant="outline"
                onClick={() => readSkill(reading.item, reading.index)}>{t("retry")}</Button>}
            </div> : <div role="status" className="flex justify-center py-8"><Loader2 className="size-5 animate-spin" aria-label={t("filesLoading")} /></div>}
          </div>
          <div className="mt-5 flex items-center justify-between gap-3 border-t px-5 py-4 sm:px-6">
            <span className="text-2sm text-muted-foreground">{t("skillsReadOnly")}</span>
            <Button variant="outline" onClick={() => setReading(undefined)}>{t("close")}</Button>
          </div>
        </DialogContent>
      </Dialog>}
    </DialogContent>
  </Dialog>;
}

/** Resolve service controls from the team's current catalog, never from an uploaded manifest. */
function InstalledServices({ orgId, ids, close }: { orgId: string; ids: string[]; close: () => void }) {
  const { t } = useLocale();
  const { items, reload } = usePluginCatalog(orgId, "");
  const selected = items?.filter(item => ids.includes(item.id));
  const complete = selected?.length === ids.length && selected.every(item => item.connections.every(c => c.status === "enabled"));
  const recorded = React.useRef(false);
  function first(action: "login" | "later") {
    if (recorded.current) return;
    recorded.current = true;
    trackProductEvent("waka_plugin_setup_choice", { org_id: orgId, action });
  }
  function finish() {
    if (!complete && selected?.some(item => item.connections.some(c => c.management))) first("later");
    close();
  }
  return <Dialog open onOpenChange={open => { if (!open) finish(); }}>
    <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto transition-none data-[nested-dialog-open]:invisible">
      <DialogHeader className="pr-8 text-left">
        <DialogTitle>{t("pluginSetupTitle")}</DialogTitle>
        <DialogDescription>{t("pluginSetupNote")}</DialogDescription>
      </DialogHeader>
      {items === undefined ? <Loader2 className="size-5 animate-spin" aria-label={t("filesLoading")} /> : <>
        {selected?.map(item => <section key={item.id} className="space-y-3 text-sm [overflow-wrap:anywhere]">
          <PluginSummary item={item} />
          <PluginConnections item={item} manage={{ orgId, installationId: item.id, reload, onLogin: () => first("login") }} />
        </section>)}
        {selected?.length !== ids.length && <div className="space-y-2">
          <p role="alert">{t("pluginLoadFailed")}</p>
          <Button variant="outline" onClick={reload}>{t("retry")}</Button>
        </div>}
      </>}
      <DialogFooter><Button variant="outline" onClick={finish}>{t(complete ? "close" : "pluginSetupLater")}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
