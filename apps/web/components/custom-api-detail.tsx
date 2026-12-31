"use client";

import { Breadcrumb } from "@/components/page-header";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { saveResult, useSettingSaves } from "@/hooks/use-setting-saves";
import { errorCopyKey } from "@/lib/error-copy";
import { useDemo } from "@/lib/state";
import { useLocale } from "@/lib/i18n";
import type { CustomApiView } from "@/lib/custom-api";
import { customApiToolsUrl, sendJson } from "@/lib/api/real-client";
import { CustomApiDialog } from "./custom-api-form";
import { PageHeader, PageLoadError } from "./page-header";
import { FormFailure } from "./connector-shared";
import { PausedNotice } from "./mcp-servers";
import { SwitchRow } from "./settings-panel";
import { ToolPolicyTable } from "./tool-policy-table";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Skeleton } from "./ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

type Detail = { api: CustomApiView; canManage: boolean; externalPermissionsEnabled: boolean };

export function CustomApiDetail({ id }: { id: string }) {
  const { organizationId } = useDemo();
  return organizationId ? <DetailView key={organizationId + id} orgId={organizationId} id={id} /> : null;
}

function DetailView({ id, orgId }: { id: string; orgId: string }) {
  const { t } = useLocale();
  const router = useRouter();
  const url = `/api/orgs/${orgId}/custom-apis/${encodeURIComponent(id)}`;
  const [data, setData] = useState<Detail>();
  const [loadError, setLoadError] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { saves, save } = useSettingSaves();
  useEffect(() => {
    let cancelled = false;
    void sendJson(url, "GET").then(({ status, body }) => {
      if (cancelled) return;
      if (status === 200) setData(body as Detail);
      else setLoadError(typeof body?.error === "string" ? body.error : { status });
    });
    return () => { cancelled = true; };
  }, [url, attempt]);

  const crumbs = [{ href: "/connector", label: t("connectorTitle") }, { href: "/connector?tab=mcp", label: t("customTab") }];
  if (!data) return <div className="w-full space-y-6">
    <Breadcrumb items={crumbs} />
    {loadError ? <PageLoadError error={loadError} onRetry={() => { setLoadError(undefined); setAttempt(attempt + 1); }} />
      : <Skeleton aria-busy="true" className="h-44 w-full" />}
  </div>;
  const { api, canManage } = data;
  const isPersonal = api.scope === "personal";
  const paused = Boolean(api.pausedByAdmin);
  // The owner of a paused API can still look at it and delete it. The server refuses anything else.
  const canEdit = canManage && !paused;
  const close = () => setDialog(null);
  const show = (updated: CustomApiView) => setData((current) => current && { ...current, api: updated });
  const change = (key: string, patch: Partial<CustomApiView>) => void save(key, async () => {
    const answer = await sendJson(url, "PATCH", patch);
    if (answer.status === 200) show(answer.body.api as CustomApiView);
    return saveResult(answer);
  });
  async function remove() {
    setSaving(true);
    const answer = await sendJson(url, "DELETE");
    setSaving(false);
    if (answer.status === 200) router.replace("/connector?tab=mcp");
    else setFailure(t(errorCopyKey(typeof answer.body?.error === "string" ? answer.body.error : { status: answer.status })));
  }
  return <div className="w-full space-y-6">
    <Breadcrumb items={crumbs} current={api.name} />
    <PageHeader
      title={
        <span className="inline-flex flex-wrap items-center gap-2 break-words">
          <span>{api.name}</span>
          {isPersonal ? <Badge variant="secondary">{t("customScopePersonal")}</Badge> : null}
          {paused ? <Badge variant="outline">{t("customPausedByAdmin")}</Badge> : null}
        </span>
      }
      description={<span className="break-all">{api.baseUrl}</span>}
    />
    {paused && <PausedNotice />}
    {!api.connected && !paused && <p className="text-sm text-warning">{t("apiPending")}</p>}
    <Tabs defaultValue="tools" className="gap-5">
      <TabsList>
        <TabsTrigger value="tools">{t("connectorTabTools")}</TabsTrigger>
        <TabsTrigger value="settings">{t("connectorTabSettings")}</TabsTrigger>
      </TabsList>
      <TabsContent value="tools">
        <ToolPolicyTable key={api.allowedMethods.join()} url={customApiToolsUrl(orgId, id)} help={t("apiToolHelp")} readOnly={t("apiToolReadOnly")} paused={paused} />
      </TabsContent>
      <TabsContent value="settings" className="space-y-5">
        {isPersonal && <p className="text-2sm text-muted-foreground">{t("customPersonalDirectOnlyHint")}</p>}
        <div className="divide-y divide-border rounded-xl border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <span>{api.allowedMethods.join(" · ")}</span>
            {canEdit && <Button variant="outline" disabled={saving} onClick={() => setDialog("edit")}>{t("apiEdit")}</Button>}
          </div>
          <SwitchRow label={t("mcpEnable")} checked={api.enabled} disabled={!canEdit || saves.enabled?.status === "saving"} save={saves.enabled}
            onChange={(enabled) => change("enabled", { enabled })} />
          {data.externalPermissionsEnabled && !isPersonal && <SwitchRow label={t("mcpExternalChannelsLabel")} checked={api.allowExternalChannels}
            disabled={!canEdit || saves.external?.status === "saving"} save={saves.external} onChange={(allowExternalChannels) => change("external", { allowExternalChannels })} />}
        </div>
        {canManage && <Button variant="destructive" disabled={saving} onClick={() => { setFailure(null); setDialog("delete"); }}>{t("apiDelete")}</Button>}
      </TabsContent>
    </Tabs>
    {dialog === "edit" && <CustomApiDialog api={api} onClose={close} onSaved={(updated) => { show(updated); close(); }} />}
    {dialog === "delete" && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("apiDelete")}</DialogTitle>
          <DialogDescription>{t("apiConfirm", { name: api.name })}</DialogDescription>
        </DialogHeader>
        {failure && <FormFailure title={t("apiDeleteFailed")} reason={failure} />}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>{t("cancel")}</Button>
          <Button variant="destructive" disabled={saving} onClick={() => void remove()}>{t("delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
