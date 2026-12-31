"use client";

import { useEffect, useRef, useState } from "react";
import type { ToolPolicyMode, ToolPolicyUpdate } from "@waka/db";
import { saveResult, useSettingSaves } from "@/hooks/use-setting-saves";
import { useLocale } from "@/lib/i18n";
import { sendJson } from "@/lib/api/real-client";
import type { ConnectorTool } from "@/lib/api/connector-tools";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { PageLoadError } from "./page-header";
import { SaveFailure, SaveStatus } from "./settings-panel";
import { Skeleton } from "./ui/skeleton";

const modes = ["off", "auto", "ask"] as const;
/** What a change of every tool is saved as. A change of one tool is saved as that tool. */
const ALL = "";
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
  /** An admin turned this kind of account off. The page says so above the table, and nothing can be changed. */
  paused?: boolean;
};

function applyOverrides(tools: ConnectorTool[], overrides: Map<string, ToolPolicyMode | null>) {
  return tools.map(tool => {
    const overrideMode = overrides.get(tool.actionId) ?? null;
    return { ...tool, overrideMode, effectiveMode: overrideMode ?? tool.defaultMode };
  }).filter(tool => tool.available || tool.overrideMode);
}

/** The tools of one connected account, from any source, each Off, Auto or Ask. */
export function ToolPolicyTable({ url, help, readOnly, unreachable, paused = false }: Props) {
  const { t } = useLocale();
  const [data, setData] = useState<Tools | null>(null);
  const [query, setQuery] = useState("");
  const { saves, save: send } = useSettingSaves();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  // Retry starts from what the table shows by then.
  const latest = useRef(data);
  useEffect(() => { latest.current = data; });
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

  const { tools } = data;
  const canManage = data.canManage && !paused;
  if (unreachable && !tools.length) return saves[ALL] ? <SaveStatus state={saves[ALL]} /> : null;
  const labels = { off: t("connectorToolOff"), auto: t("connectorToolAuto"), ask: t("connectorToolAsk") };
  const all = { off: t("connectorToolAllOff"), auto: t("connectorToolAllAuto"), ask: t("connectorToolAllAsk") };
  const filter = query.trim().toLowerCase();
  const rows = tools.filter(tool => [tool.name, tool.actionId, tool.description].some(field => field.toLowerCase().includes(filter)));
  const save = (updates: ToolPolicyUpdate[] | null) => {
    if (saving || !canManage) return;
    void send(updates?.length === 1 ? updates[0].actionId : ALL, async () => {
      const before = latest.current ?? data;
      setSaving(true);
      const pending = new Map(before.tools.map(tool => [tool.actionId, tool.overrideMode]));
      if (!updates) pending.clear();
      else for (const item of updates) pending.set(item.actionId, item.mode);
      setData({ ...before, tools: applyOverrides(before.tools, pending) });
      const payload = !updates ? { resetAll: true } : updates.length === 1 ? updates[0] : { updates };
      const response = await sendJson(url, "PATCH", payload);
      const { status, body } = response;
      const overrides = status === 200 && body.overrides && typeof body.overrides === "object" ? new Map(Object.entries(body.overrides as Record<string, ToolPolicyMode>)) : null;
      setData(overrides ? { ...before, tools: applyOverrides(before.tools, overrides) } : { ...before, canManage: status !== 403 && before.canManage });
      setSaving(false);
      return overrides ? {} : status === 200 ? { error: { code: "invalid_response" } } : saveResult(response);
    });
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
              onClick={() => save(available.map(({ actionId }) => ({ actionId, mode })))}>{all[mode]}</Button>
          ))}
          <Button size="sm" variant="ghost" disabled={saving || !tools.some(tool => tool.overrideMode)}
            onClick={() => save(null)}>{t("connectorToolReset")}</Button>
        </div>}
        {saves[ALL] ? <SaveStatus state={saves[ALL]} /> : null}
      </div>
      <SaveFailure state={saves[ALL]} />
      {!canManage && !paused && <p className="rounded-lg bg-muted px-4 py-3 text-sm">{readOnly}</p>}
      <div className="divide-y divide-border rounded-xl border border-border bg-card">
        {!rows.length && <p className="p-6 text-center text-sm text-muted-foreground">{t("connectorToolEmpty")}</p>}
        {rows.map(tool => (
          <div key={tool.actionId} className="flex min-w-0 flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-x-2">
                <h3 className="text-sm font-medium">{tool.name}</h3>
                {tool.overrideMode && <span className="text-xs text-muted-foreground">{t("connectorToolCustom")}</span>}
                {tool.overrideMode && canManage && <button type="button" disabled={saving}
                  className="text-xs text-primary hover:underline focus-visible:outline-ring" onClick={() => save([{ actionId: tool.actionId, mode: null }])}>
                  {t("connectorToolResetOne")}
                </button>}
                {saves[tool.actionId] ? <SaveStatus state={saves[tool.actionId]} /> : null}
              </div>
              <p className="text-[13px] text-muted-foreground">{tool.available ? tool.description : unreachable ?? t("connectorToolMissing")}</p>
              <SaveFailure state={saves[tool.actionId]} />
            </div>
            <div role="group" aria-label={tool.name} className="inline-flex shrink-0 self-start rounded-lg bg-muted p-1 sm:self-center">
              {modes.map(mode => (
                <button key={mode} type="button" aria-pressed={tool.effectiveMode === mode} disabled={!canManage || !tool.available || saving}
                  className="h-8 rounded-sm border border-transparent px-3 text-[13px] font-medium text-muted-foreground enabled:hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-border aria-pressed:bg-card aria-pressed:text-foreground"
                  onClick={() => save([{ actionId: tool.actionId, mode }])}>{labels[mode]}</button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
