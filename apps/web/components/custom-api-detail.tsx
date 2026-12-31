"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { useDemo } from "@/lib/state";
import { useLocale } from "@/lib/i18n";
import type { CustomApiView } from "@/lib/custom-api";
import { customApiToolsUrl, sendJson } from "@/lib/api/real-client";
import { CustomApiDialog } from "./custom-api-form";
import { PageHeader, PageLoadError } from "./page-header";
import { ToolPolicyTable } from "./tool-policy-table";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Skeleton } from "./ui/skeleton";
import { Switch } from "./ui/switch";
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
  const [data, setData] = useState<Detail | null>();
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void sendJson(url, "GET").then(({ status, body }) => {
      if (!cancelled) setData(status === 200 ? body as Detail : null);
    });
    return () => { cancelled = true; };
  }, [url]);

  if (data === undefined) return <Skeleton className="h-44 w-full" />;
  if (!data) return <PageLoadError message={t("connectorLoadError")} />;
  const { api, canManage } = data;
  const isPersonal = api.scope === "personal";
  const close = () => setDialog(null);
  const save = (updated: CustomApiView) => {
    setData({ ...data, api: updated });
    close();
    toast.success(t("connectorToastSaved"));
  };
  async function update(patch?: Partial<CustomApiView>) {
    setSaving(true);
    const { status, body } = await sendJson(url, patch ? "PATCH" : "DELETE", patch);
    setSaving(false);
    if (status !== 200) return toast.error(t("connectorErrorSave"));
    if (patch) save(body.api as CustomApiView);
    else router.replace("/connector?tab=mcp");
  }
  return <div className="mx-auto w-full max-w-[896px] space-y-6">
    <Link className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground" href="/connector?tab=mcp">
      <ArrowLeft className="size-4" />{t("connectorTitle")}
    </Link>
    <PageHeader
      title={
        <span className="inline-flex flex-wrap items-center gap-2.5 break-words">
          <span>{api.name}</span>
          {isPersonal ? <Badge variant="secondary">{t("customScopePersonal")}</Badge> : null}
          {api.pausedByAdmin ? <Badge variant="outline">{t("customPausedByAdmin")}</Badge> : null}
        </span>
      }
      description={<span className="break-all">{api.baseUrl}</span>}
    />
    {api.pausedByAdmin && (
      <p role="status" className="rounded-xl border border-warning/30 bg-warning/5 px-4 py-3 text-sm text-foreground">
        {t("customPausedByAdminHint")}
      </p>
    )}
    {!api.connected && <p className="text-sm text-warning">{t("apiPending")}</p>}
    <Tabs defaultValue="tools" className="gap-5">
      <TabsList>
        <TabsTrigger value="tools">{t("connectorTabTools")}</TabsTrigger>
        <TabsTrigger value="settings">{t("connectorTabSettings")}</TabsTrigger>
      </TabsList>
      <TabsContent value="tools">
        <ToolPolicyTable key={api.allowedMethods.join()} url={customApiToolsUrl(orgId, id)} help={t("apiToolHelp")} readOnly={t("apiToolReadOnly")} />
      </TabsContent>
      <TabsContent value="settings" className="space-y-5">
        {isPersonal && <p className="text-[13px] text-muted-foreground">{t("customPersonalDirectOnlyHint")}</p>}
        <div className="divide-y divide-border rounded-xl border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <span>{api.allowedMethods.join(" · ")}</span>
            {canManage && <Button variant="outline" disabled={saving} onClick={() => setDialog("edit")}>{t("apiEdit")}</Button>}
          </div>
          <label className="flex items-center justify-between gap-3 p-4">{t("mcpEnable")}
            <Switch checked={api.enabled} disabled={!canManage || saving} onCheckedChange={enabled => void update({ enabled })} />
          </label>
          {data.externalPermissionsEnabled && !isPersonal && <label className="flex items-center justify-between gap-3 p-4">{t("mcpExternalChannelsLabel")}
            <Switch checked={api.allowExternalChannels} disabled={!canManage || saving} onCheckedChange={allowExternalChannels => void update({ allowExternalChannels })} />
          </label>}
        </div>
        {canManage && <Button variant="destructive" disabled={saving} onClick={() => setDialog("delete")}>{t("apiDelete")}</Button>}
      </TabsContent>
    </Tabs>
    {dialog === "edit" && <CustomApiDialog api={api} onClose={close} onSaved={save} />}
    {dialog === "delete" && <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("apiDelete")}</DialogTitle>
          <DialogDescription>{t("apiConfirm", { name: api.name })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>{t("cancel")}</Button>
          <Button variant="destructive" disabled={saving} onClick={() => void update()}>{t("delete")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
