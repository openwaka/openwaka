"use client";

import { useEffect, useState } from "react";
import type { ToolPolicyMode, ToolPolicyUpdate } from "@waka/db";
import { toast } from "sonner";
import { useLocale } from "@/lib/i18n";
import { sendJson } from "@/lib/api/real-client";
import type { ConnectorTool } from "@/lib/api/connector-tools";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PageLoadError } from "./page-header";
import { Skeleton } from "./ui/skeleton";

const modes = ["off", "auto", "ask"] as const;
type Tools = { tools: ConnectorTool[]; canManage: boolean };
type Props = {
  /** The endpoint that lists the tools with GET and saves choices with PATCH. */
  url: string;
  /** What the three modes do for this kind of account. */
  help: string;
  /** Who can change the choices, for someone who cannot. */
  readOnly: string;
  /** Set while the account cannot be reached: why a tool that someone set cannot be shown in full. */
  unreachable?: string;
};

function applyOverrides(tools: ConnectorTool[], overrides: Map<string, ToolPolicyMode | null>) {
  return tools.map(tool => {
    const overrideMode = overrides.get(tool.actionId) ?? null;
    return { ...tool, overrideMode, effectiveMode: overrideMode ?? tool.defaultMode };
  }).filter(tool => tool.available || tool.overrideMode);
}

/** The tools of one connected account, from any source, each Off, Auto or Ask. */
export function ToolPolicyTable({ url, help, readOnly, unreachable }: Props) {
  const { t } = useLocale();
  const [data, setData] = useState<Tools | null>(null);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void sendJson(url, "GET").then(({ status, body }) => {
      if (cancelled) return;
      if (status !== 200 || !Array.isArray(body.tools)) setError(true);
      else setData({ tools: body.tools, canManage: body.canManage === true });
    });
    return () => { cancelled = true; };
  }, [url, revision]);

  if (error) return <PageLoadError message={t("connectorLoadError")} onRetry={() => { setError(false); setRevision(revision + 1); }} />;
  if (!data) return <Skeleton className="h-40 w-full" />;

  const { tools, canManage } = data;
  if (unreachable && !tools.length) return null;
  const labels = { off: t("connectorToolOff"), auto: t("connectorToolAuto"), ask: t("connectorToolAsk") };
  const all = { off: t("connectorToolAllOff"), auto: t("connectorToolAllAuto"), ask: t("connectorToolAllAsk") };
  const filter = query.trim().toLowerCase();
  const rows = tools.filter(tool => [tool.name, tool.actionId, tool.description].some(field => field.toLowerCase().includes(filter)));
  const save = async (updates: ToolPolicyUpdate[] | null) => {
    if (saving || !canManage) return;
    setSaving(true);
    const pending = new Map(tools.map(tool => [tool.actionId, tool.overrideMode]));
    if (!updates) pending.clear();
    else for (const item of updates) pending.set(item.actionId, item.mode);
    setData({ tools: applyOverrides(tools, pending), canManage });
    const payload = !updates ? { resetAll: true } : updates.length === 1 ? updates[0] : { updates };
    const { status, body } = await sendJson(url, "PATCH", payload);
    if (status === 200 && body.overrides && typeof body.overrides === "object") {
      const overrides = new Map(Object.entries(body.overrides as Record<string, ToolPolicyMode>));
      setData({ tools: applyOverrides(tools, overrides), canManage });
      toast.success(t("connectorToastSaved"));
    } else {
      setData({ tools, canManage: status !== 403 && canManage });
      toast.error(t("connectorErrorSave"));
    }
    setSaving(false);
  };
  const available = tools.filter(tool => tool.available);
  return (
    <section className="min-w-0 space-y-4" aria-busy={saving}>
      <p className="text-[13px] text-muted-foreground">{help}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="min-w-0 flex-1 basis-52" type="search" placeholder={t("connectorToolSearch")}
          aria-label={t("connectorToolSearch")} value={query} onChange={event => setQuery(event.target.value)} />
        {canManage && <div className="flex flex-wrap gap-1">
          {(["auto", "ask", "off"] as const).map(mode => (
            <Button key={mode} size="sm" variant="outline" disabled={saving || !available.length}
              onClick={() => void save(available.map(({ actionId }) => ({ actionId, mode })))}>{all[mode]}</Button>
          ))}
          <Button size="sm" variant="ghost" disabled={saving || !tools.some(tool => tool.overrideMode)}
            onClick={() => void save(null)}>{t("connectorToolReset")}</Button>
        </div>}
      </div>
      {!canManage && <p className="rounded-lg bg-muted px-4 py-3 text-sm">{readOnly}</p>}
      <div className="divide-y divide-border rounded-xl border border-border bg-card">
        {!rows.length && <p className="p-6 text-center text-sm text-muted-foreground">{t("connectorToolEmpty")}</p>}
        {rows.map(tool => (
          <div key={tool.actionId} className="flex min-w-0 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-x-2">
                <h3 className="text-sm font-medium">{tool.name}</h3>
                {tool.overrideMode && <span className="text-xs text-muted-foreground">{t("connectorToolCustom")}</span>}
                {tool.overrideMode && canManage && <button type="button" disabled={saving}
                  className="text-xs text-primary hover:underline focus-visible:outline-ring" onClick={() => void save([{ actionId: tool.actionId, mode: null }])}>
                  {t("connectorToolResetOne")}
                </button>}
              </div>
              <p className="text-[13px] text-muted-foreground">{tool.available ? tool.description : unreachable ?? t("connectorToolMissing")}</p>
            </div>
            <div role="group" aria-label={tool.name} className="inline-flex shrink-0 self-start rounded-lg bg-muted p-1 sm:self-center">
              {modes.map(mode => (
                <button key={mode} type="button" aria-pressed={tool.effectiveMode === mode} disabled={!canManage || !tool.available || saving}
                  className="h-8 rounded-sm border border-transparent px-3 text-[13px] font-medium text-muted-foreground enabled:hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-border aria-pressed:bg-card aria-pressed:text-foreground"
                  onClick={() => void save([{ actionId: tool.actionId, mode }])}>{labels[mode]}</button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
