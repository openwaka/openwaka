"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { sendJson } from "@/lib/api/real-client";
import { brlDecimal, brlInput, DEFAULT_MAX_CENTS, formatBrl, parseBrl } from "@/lib/asaas/money";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { useDemo } from "@/lib/state";
import { PageHeader, PageLoadError } from "./page-header";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Skeleton } from "./ui/skeleton";
import { IntegrationView } from "./unified-integrations";

type Environment = "sandbox" | "production";
type Connection = { environment: Environment; account: string; maxCharge: string; defaultMax: boolean };
type Detail = { offered: boolean; canManage: boolean; connection: Connection | null };
const environments = { sandbox: "asaasSandbox", production: "asaasProduction" } as const satisfies Record<Environment, TranslationKey>;

export function AsaasDetail() {
  const { organizationId } = useDemo();
  return organizationId ? <DetailView key={organizationId} url={`/api/orgs/${organizationId}/asaas`} /> : null;
}

function DetailView({ url }: { url: string }) {
  const { t, locale } = useLocale();
  const [data, setData] = useState<Detail | null>();
  const [dialog, setDialog] = useState<"key" | "limit" | "disconnect" | null>(null);
  useEffect(() => {
    let cancelled = false;
    void sendJson(url, "GET").then(({ status, body }) => {
      if (!cancelled) setData(status === 200 ? body as Detail : null);
    });
    return () => { cancelled = true; };
  }, [url]);

  if (data === undefined) return <Skeleton className="h-44 w-full" />;
  if (!data) return <PageLoadError message={t("connectorLoadError")} />;
  const { offered, canManage, connection } = data;
  // Without the flag this address belongs to the app catalog, as for any other service.
  if (!offered && !connection) return <IntegrationView service="asaas" />;
  const saved = (next: Connection | null) => {
    setData({ ...data, connection: next });
    setDialog(null);
    toast.success(t("connectorToastSaved"));
  };
  return <div className="mx-auto w-full max-w-[896px] space-y-6">
    <Link className="inline-flex items-center gap-1 text-2sm text-muted-foreground hover:text-foreground" href="/connector">
      <ArrowLeft className="size-4" />{t("connectorTitle")}
    </Link>
    <PageHeader title="Asaas" description={t("asaasDesc")}
      actions={canManage && offered && !connection ? <Button onClick={() => setDialog("key")}>{t("asaasConnect")}</Button> : undefined} />
    {!offered && <p className="text-sm text-warning">{t("asaasOff")}</p>}
    {connection ? <>
      <dl className="divide-y divide-border rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0"><dt className="text-2sm text-muted-foreground">{t("asaasAccount")}</dt>
            <dd className="break-words font-medium">{connection.account}</dd>
            <dd className="text-2sm text-muted-foreground">{t(environments[connection.environment])}</dd></div>
          {canManage && offered && <Button variant="outline" onClick={() => setDialog("key")}>{t("asaasReplace")}</Button>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0"><dt className="text-2sm text-muted-foreground">{t("asaasMax")}</dt>
            <dd className="font-medium">{formatBrl(parseBrl(connection.maxCharge)!, locale)}</dd>
            {connection.defaultMax && <dd className="text-2sm text-muted-foreground">{t("asaasMaxDefault")}</dd>}</div>
          {canManage && <Button variant="outline" onClick={() => setDialog("limit")}>{t("asaasMaxEdit")}</Button>}
        </div>
      </dl>
      <p className="text-sm text-muted-foreground">{t("asaasApproval")}</p>
      {canManage && <Button variant="destructive" onClick={() => setDialog("disconnect")}>{t("asaasDisconnect")}</Button>}
    </> : <div className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm">
      <p>{t("asaasMoney")}</p>
      <p>{t("asaasApproval")}</p>
      {!canManage && <p className="font-medium">{t("asaasAdminOnly")}</p>}
    </div>}
    {dialog && <AsaasDialog key={dialog} kind={dialog} url={url} connection={connection} onClose={() => setDialog(null)} onSaved={saved} />}
  </div>;
}

function AsaasDialog({ kind, url, connection, onClose, onSaved }: {
  kind: "key" | "limit" | "disconnect"; url: string; connection: Connection | null; onClose: () => void; onSaved: (next: Connection | null) => void;
}) {
  const { t, locale } = useLocale();
  const maxHelp = t("asaasMaxHelp", { amount: formatBrl(DEFAULT_MAX_CENTS, locale) });
  const [environment, setEnvironment] = useState<Environment>(connection?.environment ?? "production");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<TranslationKey>();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    const text = String(form.get("max") ?? "").trim();
    const maxCharge = text ? brlInput(text) : null;
    if (text && !maxCharge) return setError("asaasErrorMax");
    setSaving(true);
    setError(undefined);
    const { status, body } = kind === "disconnect" ? await sendJson(url, "DELETE")
      : kind === "limit" ? await sendJson(url, "PATCH", { maxCharge })
      : await sendJson(url, "PUT", { environment, key: form.get("key"), maxCharge });
    setSaving(false);
    if (status === 200) onSaved(kind === "disconnect" ? null : body.connection as Connection);
    else setError(errorCopyKey(body.error));
  }

  const title = t(kind === "disconnect" ? "asaasDisconnect" : kind === "limit" ? "asaasMaxEdit" : connection ? "asaasReplace" : "asaasConnect");
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{kind === "limit" ? maxHelp : t(kind === "disconnect" ? "asaasDisconnectConfirm" : "asaasKeyHelp")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="grid min-w-0 gap-4">
        {kind === "key" && <>
          <div className="grid gap-1.5">
            <label className="font-medium" htmlFor="asaas-environment">{t("asaasEnvironment")}</label>
            <Select value={environment} onValueChange={value => { if (value) setEnvironment(value as Environment); }}>
              <SelectTrigger id="asaas-environment" className="w-full"><SelectValue>{t(environments[environment])}</SelectValue></SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {(["production", "sandbox"] as const).map(value => <SelectItem key={value} value={value}>{t(environments[value])}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <label className="grid gap-1.5 font-medium">{t("connectorApiKeyLabel")}
            <Input name="key" type="password" required maxLength={500} autoComplete="new-password" /></label>
        </>}
        {kind !== "disconnect" && <div className="space-y-1.5">
          <label className="grid gap-1.5 font-medium">{t("asaasMaxLabel")}
            <Input name="max" inputMode="decimal" autoComplete="off" maxLength={20} defaultValue={connection && !connection.defaultMax ? connection.maxCharge : ""} placeholder={brlDecimal(DEFAULT_MAX_CENTS)} /></label>
          {kind === "key" && <p className="text-2sm text-muted-foreground">{maxHelp}</p>}
        </div>}
        {error && <p role="alert" className="text-destructive">{t(error)}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>{t("cancel")}</Button>
          <Button type="submit" variant={kind === "disconnect" ? "destructive" : "default"} disabled={saving}>{t(kind === "disconnect" ? "asaasDisconnect" : "save")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
