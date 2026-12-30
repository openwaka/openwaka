"use client";

import * as React from "react";
import { Loader2, RefreshCw, Upload } from "lucide-react";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { comparePluginSource } from "@/lib/api/real-client";
import type { PluginComparison } from "@/lib/api/plugin-update";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

type Installed = { id: string; name: string; displayName?: string; source: "zip" | "github"; version?: string; branch?: string | null };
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

export function PluginUpdates({ item, orgId, reload }: { item: Installed; orgId: string; reload: () => void }) {
  const { t } = useLocale();
  const input = React.useRef<HTMLInputElement>(null);
  const [branch, setBranch] = React.useState("");
  const [error, setError] = React.useState<TranslationKey>();
  const [result, setResult] = React.useState<PluginComparison>();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const zip = item.source === "zip";
  const legacy = !zip && item.branch === undefined;
  const fixed = !zip && item.branch === null;
  const label = zip ? "pluginCompareZip" : "pluginCheckNow";

  async function check(file?: File) {
    if (busy) return;
    setResult(undefined);
    setError(undefined);
    if (file && file.size > 4 * 1024 * 1024) return setError("pluginZipLimit");
    const form = new FormData();
    form.set("id", item.id);
    if (file) form.set("zip", file);
    if (legacy) form.set("branch", branch.trim());
    setBusy(true);
    const { status, body } = await comparePluginSource(orgId, form);
    setBusy(false);
    if (status !== 200) {
      if (status === 404 || status === 409) reload();
      return setError(body.error === "too_large" ? "pluginZipLimit"
        : zip && body.error === "invalid_package" ? "pluginWrongZip" : "pluginUpdateUnavailable");
    }
    if (legacy) reload();
    setResult(body as unknown as PluginComparison);
    setOpen(!!body.changed);
  }

  return <section className="space-y-2 border-t pt-3" aria-busy={busy}>
    <h3 className="font-semibold">{t("pluginUpdates")}</h3>
    <p className="text-2sm text-muted-foreground">{zip ? t("pluginZipHelp") : fixed ? t("pluginPinned")
      : legacy ? t("pluginBranchHelp") : t("pluginBranch", { name: item.branch! })}</p>
    {zip && <input ref={input} type="file" accept=".zip" hidden onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file) void check(file);
    }} />}
    {legacy && <Input value={branch} maxLength={1024} disabled={busy} onChange={e => setBranch(e.target.value)}
      aria-label={t("pluginBranchLabel")} placeholder={t("pluginBranchLabel")} />}
    {!fixed && <Button variant="outline" size="sm" disabled={busy || (legacy && !branch.trim())}
      onClick={() => zip ? input.current?.click() : check()}>
      {busy ? <Loader2 className="animate-spin" /> : zip ? <Upload /> : <RefreshCw />}{t(label)}
    </Button>}
    {error && <p role="alert" className="text-2sm text-destructive">{t(error)}</p>}
    {result && !result.changed && <p role="status" className="text-2sm">{t("pluginSame")}</p>}
    {result?.changed && <>
      <div><Button size="sm" variant="link" className="px-0" onClick={() => setOpen(true)}>{t("pluginViewChanges")}</Button></div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel={t("close")} className="max-h-[85dvh] overflow-y-auto [overflow-wrap:anywhere] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="pr-8">{t("pluginDiff")}</DialogTitle>
            <DialogDescription>{t("pluginOnlyPreview")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-x-2">
            <span className="font-semibold">{item.displayName || item.name}</span>
            {item.version && result.version && <span className="text-muted-foreground">
              {item.version === result.version ? t("pluginVersionSame", { version: result.version }) : <>{item.version} → {result.version}</>}
            </span>}
          </div>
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
          <Changes title="pluginDomainChanges" items={result.services} />
          <Changes title="pluginSkillChanges" items={result.skills} />
          {!result.skillFilesChanged && <p className="text-muted-foreground">{t("pluginSkillsUnchanged")}</p>}
        </DialogContent>
      </Dialog>
    </>}
  </section>;
}
