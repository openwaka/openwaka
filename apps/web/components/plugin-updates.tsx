"use client";

import * as React from "react";
import { ChevronDown, GraduationCap, Loader2, RefreshCw, Upload } from "lucide-react";
import { toast } from "sonner";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { comparePluginSource } from "@/lib/api/real-client";
import { localeTag } from "@/lib/locale";
import type { PluginCheck } from "@/lib/api/plugin-checks";
import type { PluginComparison } from "@/lib/api/plugin-update";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

export type { PluginCheck };

export function PluginStatus({ check, compact }: { check: PluginCheck; compact?: boolean }) {
  const { t, locale } = useLocale();
  const time = (stamp: string) => new Date(stamp).toLocaleString(localeTag(locale), { dateStyle: "short", timeStyle: "short" });
  return <span className="block space-y-1 text-2sm text-muted-foreground">
    {!compact && <span className="block">{t("pluginDaily")}</span>}
    {check.changed && <span className="block font-medium text-primary">
      {check.version ? t("pluginNewVersion", { version: check.version }) : t("pluginFilesChanged")}
    </span>}
    {!compact && check.changed === false && !check.failedAt && <span role="status" className="block">{t("pluginSame")}</span>}
    {check.checkedAt && <span className="block">{t("pluginLastCheck", { time: time(check.checkedAt) })}</span>}
    {check.failedAt && <span className="block text-destructive">{t("pluginFailedCheck", { time: time(check.failedAt) })}</span>}
    {!compact && !check.failedAt && !check.checkedAt && <span className="block">{t("pluginWaiting")}</span>}
  </span>;
}

type Installed = { update?: PluginCheck; id: string; name: string; displayName?: string; source: "zip" | "github"; version?: string; branch?: string | null;
  listed?: string; newer?: boolean };
type Review = PluginComparison & {
  review?: string; enabled?: boolean; installedVersion?: string; installedSkills?: string[]; commit?: string; zip?: File;
};
const labels = { added: "pluginAdded", modified: "pluginModified", removed: "pluginRemovedItems" } as const;
const kinds = ["added", "modified", "removed"] as const;

function Changes({ title, items }: { title: TranslationKey; items: Partial<Record<typeof kinds[number], string[]>> }) {
  const { t } = useLocale();
  if (!kinds.some(key => items[key]?.length)) return null;
  return <section className="space-y-2">
    <h3 className="font-semibold">{t(title)}</h3>
    {kinds.map(key => items[key]?.map(value => <div key={key + value} className="flex flex-wrap gap-x-3">
      <span className="text-muted-foreground">{t(labels[key])}</span><span>{value}</span>
    </div>))}
  </section>;
}

function SkillChanges({ result }: { result: Review }) {
  const { t } = useLocale();
  const instructions = result.instructions ?? [];
  if (!instructions.length) return result.skillFilesChanged ? null : <p className="text-muted-foreground">{t("pluginSkillsUnchanged")}</p>;
  const unchanged = result.installedSkills?.filter(name => !instructions.some(skill => skill.name === name));
  return <section className="space-y-2">
    <h3 className="font-semibold">{t("pluginSkillChanges")}</h3>
    <div className="divide-y overflow-hidden rounded-xl border">
      {instructions.map(({ name, lines, truncated, otherFilesChanged }) => {
        const kind = kinds.find(key => result.skills[key].includes(name))!;
        return <details key={name} className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-muted/50">
            <GraduationCap className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 font-medium">{name}</span>
            <span className="text-xs text-muted-foreground">{t(labels[kind])}</span>
            <ChevronDown className="size-4 shrink-0 group-open:rotate-180" />
          </summary>
          <div className="max-h-60 overflow-y-auto border-t text-2sm">
            {otherFilesChanged && (lines.length > 0 || truncated) && <p className="p-3">{t("pluginOtherFilesChanged")}</p>}
            {!lines.length && !truncated && <p className="p-3 text-muted-foreground">{t("pluginContentOnly")}</p>}
            {lines.map((line, index) => <div key={index} className={"whitespace-pre-wrap px-3 py-0.5 font-mono " +
              (line.startsWith("+") ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                : "bg-rose-500/10 text-rose-800 dark:text-rose-200")} dir="auto">{line}</div>)}
          </div>
        </details>;
      })}
      {!!unchanged?.length && <p className="px-3 py-2 text-2sm text-muted-foreground">{t("pluginSameSkill")} · {unchanged.join(", ")}</p>}
    </div>
    {instructions.some(item => item.truncated) && <p role="note" className="text-2sm">{t("pluginChangeCut")}</p>}
  </section>;
}

export function PluginUpdates({ item, orgId, reload }: { item: Installed; orgId: string; reload: () => void }) {
  const { t } = useLocale();
  const input = React.useRef<HTMLInputElement>(null);
  const [branch, setBranch] = React.useState("");
  const [error, setError] = React.useState<TranslationKey>();
  const [result, setResult] = React.useState<Review>();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const zip = item.source === "zip";
  const legacy = !zip && item.branch === undefined;
  const fixed = !zip && item.branch === null;
  // A plugin from our list has no branch. It can only move to the commit that the list names now.
  const newer = fixed && !!item.newer;
  const label = zip ? "pluginCompareZip" : newer ? "pluginViewChanges" : "pluginCheckNow";

  async function check(file?: File) {
    if (busy) return;
    setResult(undefined);
    setError(undefined);
    if (file && file.size > 4 * 1024 * 1024) return setError("pluginZipLimit");
    const form = new FormData();
    form.set("id", item.id);
    form.set("details", "1");
    if (file) form.set("zip", file);
    if (legacy) form.set("branch", branch.trim());
    setBusy(true);
    const { status, body } = await comparePluginSource(orgId, form);
    setBusy(false);
    if (status !== 200) {
      if (item.update || status === 404 || status === 409) reload();
      return setError(status === 429 ? "pluginGitHubBusy" : body.error === "too_large" ? "pluginZipLimit"
        : zip && body.error === "invalid_package" ? "pluginWrongZip" : "pluginUpdateUnavailable");
    }
    if (!zip) reload();
    setResult({ ...body as unknown as Review, zip: body.changed ? file : undefined });
    setOpen(!!body.changed);
  }

  async function apply() {
    if (busy || !result?.review || (zip && !result.zip)) return;
    const form = new FormData();
    form.set("id", item.id);
    form.set("review", result.review);
    if (result.zip) form.set("zip", result.zip);
    setBusy(true);
    const { status, body } = await comparePluginSource(orgId, form, true);
    setBusy(false);
    setOpen(false);
    setResult(undefined);
    reload();
    if (status === 200) return toast.success(t("pluginUpdated", { name: item.displayName || item.name }));
    const message = body.error === "team_limit" ? "pluginTeamLimit" : status === 409 ? "pluginUpdateStale" : "pluginUpdateFailed";
    setError(message);
    toast.error(t(message));
  }

  return <section className="space-y-2 border-t pt-3" aria-busy={busy}>
    <h3 className="font-semibold">{t("pluginUpdates")}</h3>
    <p className="text-2sm text-muted-foreground">{zip ? t("pluginZipHelp") : fixed ? t(newer ? "pluginListNewer" : item.listed ? "pluginListPinned" : "pluginPinned")
      : legacy ? t("pluginBranchHelp") : t("pluginBranch", { name: item.branch! })}</p>
    {item.update && <PluginStatus check={item.update} />}
    {zip && <input ref={input} type="file" accept=".zip" hidden onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file) void check(file);
    }} />}
    {legacy && <Input value={branch} maxLength={1024} disabled={busy} onChange={e => setBranch(e.target.value)}
      aria-label={t("pluginBranchLabel")} placeholder={t("pluginBranchLabel")} />}
    {(!fixed || newer) && <Button variant="outline" size="sm" disabled={busy || (legacy && !branch.trim())}
      onClick={() => zip ? input.current?.click() : check()}>
      {busy ? <Loader2 className="animate-spin" /> : zip ? <Upload /> : <RefreshCw />}{t(label)}
    </Button>}
    {error && <p role="alert" className="text-2sm text-destructive">{t(error)}</p>}
    {(zip || fixed) && result && !result.changed && <p role="status" className="text-2sm">{t("pluginSame")}</p>}
    {result?.changed && <>
      {!newer && <div><Button size="sm" variant="link" className="px-0" onClick={() => setOpen(true)}>{t("pluginViewChanges")}</Button></div>}
      <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
        <DialogContent closeLabel={t("close")} showCloseButton={!busy}
          className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 [overflow-wrap:anywhere] sm:max-w-xl">
          <DialogHeader className="px-5 pt-5 pb-3">
            <DialogTitle className="pr-8">{t("pluginDiff")}</DialogTitle>
            <DialogDescription>{t("pluginOnlyPreview")}</DialogDescription>
          </DialogHeader>
          <div className="min-w-0 space-y-4 overflow-y-auto px-5 pb-4">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="font-semibold">{item.displayName || item.name}</span>
              {result.installedVersion && result.version && <span className="text-muted-foreground">
                {result.installedVersion === result.version ? t("pluginVersionSame", { version: result.version }) : <>{result.installedVersion} → {result.version}</>}
              </span>}
              {result.commit && <code className="text-xs text-muted-foreground">GitHub · {result.commit.slice(0, 12)}</code>}
            </div>
            <Changes title="pluginServiceChanges" items={result.services} />
            {!!(result.services.added.length || result.services.modified.length) &&
              <p className="rounded-xl border bg-muted/40 p-3 text-2sm">{t("pluginUpdateLogin")}</p>}
            <SkillChanges result={result} />
            <section className="space-y-2">
              <h3 className="font-semibold">{t("pluginFileChanges")}</h3>
              <dl className="grid grid-cols-3 gap-2 rounded-xl bg-muted p-3">
                {kinds.map(key => <div key={key} className="flex flex-col-reverse justify-end gap-0.5 text-center">
                  <dt className="text-xs text-muted-foreground">{t(labels[key])}</dt>
                  <dd className="text-lg font-semibold tabular-nums">{result.files[key]}</dd>
                </div>)}
              </dl>
              {result.scripts > 0 && <p className="text-2sm">{t("pluginScriptChanges", { n: result.scripts })}</p>}
            </section>
          </div>
          <DialogFooter className="border-t p-4 sm:items-center">
            <span className="flex-1 text-2sm text-muted-foreground">{t(result.enabled ? "pluginUpdateOn" : "pluginUpdateOff")}</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>{t("pluginUpdateLater")}</Button>
            <Button size="sm" disabled={busy || !result.review} onClick={apply}>
              {busy && <Loader2 className="animate-spin" />}{t("pluginApplyUpdate")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>}
  </section>;
}
