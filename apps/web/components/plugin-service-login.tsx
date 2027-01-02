"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, CircleHelp, Eye, LoaderCircle, Pencil, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { ToolPolicyMode } from "@waka/db";

import { trackProductEvent } from "@/lib/analytics/product-client";
import type { PluginServiceStatus } from "@/lib/api/plugin-service-status";
import { sendJson } from "@/lib/api/real-client";
import { receiveOauthPopupMessage } from "@/lib/connector-oauth-popup";
import type { pluginToolImpact } from "@/lib/mcp-tool-policy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { Button, buttonVariants } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

export type ServiceAdmin = { id: string; version: number; enabled: boolean; redirectUrl?: string };
type Impact = ReturnType<typeof pluginToolImpact>;
type Review = {
  tools: { actionId: string; description: string; impact?: Impact; isNew?: boolean; mode: ToolPolicyMode }[];
  review: string; externalOffered: boolean; external: boolean;
};
type Screen = "login" | "tools" | "disable" | "ready";
const methods = { oauth: "pluginBrowserLogin", registered: "pluginRegistered", bearer: "mcpAuthBearer", header: "pluginKey" } as const;
const modes = { off: "connectorToolOff", ask: "connectorToolAsk", auto: "connectorToolAuto" } as const;
const selectStyle = "h-9 min-w-0 rounded-lg border bg-background px-2 text-sm";

export function PluginServiceAction({ orgId, installationId, service, status, name, domain, reload, onLogin }: {
  orgId: string; installationId: string; service: ServiceAdmin; status: PluginServiceStatus;
  name: string; domain: string; reload: () => void; onLogin?: () => void;
}) {
  const { t } = useLocale();
  const [screen, setScreen] = React.useState<Screen>();
  const [method, setMethod] = React.useState<keyof typeof methods>("oauth");
  const [identifier, setIdentifier] = React.useState("");
  const [secret, setSecret] = React.useState("");
  const [view, setView] = React.useState<Review>();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<TranslationKey>();
  const cancel = React.useRef<(() => void) | null>(null);
  React.useEffect(() => () => cancel.current?.(), []);
  const endpoint = "/api/orgs/" + orgId + "/plugins/" + installationId + "/services/" + service.id;
  const post = (body: object) => sendJson(endpoint, "POST", body);
  const reviewable = status === "review" || status === "enabled";
  const browser = method === "oauth" || method === "registered";
  const field = method === "registered" || method === "header";

  function resetFields() {
    setIdentifier("");
    setSecret("");
  }
  function close() {
    if (busy && !cancel.current) return;
    cancel.current?.();
    setBusy(false);
    setScreen(undefined);
    setView(undefined);
    setError(undefined);
    setMethod("oauth");
    resetFields();
    reload();
  }
  function fail(reason: unknown) {
    setBusy(false);
    if (reason === "registration_required") setMethod("registered");
    setError(reason === "registration_required" ? "pluginRegistrationNeeded"
      : reason === "sign_in_required" ? "pluginLoginIncomplete"
      : reason === "service_changed" || reason === "not_found" || reason === "forbidden_role" ? "pluginServiceChanged"
      : "pluginLoginFailed");
    reload();
  }
  async function review() {
    setBusy(true);
    setError(undefined);
    const { status, body } = await post({ action: "review" });
    if (status !== 200 || !Array.isArray(body.tools)) return fail(body.error);
    setView(body as Review);
    setScreen("tools");
    setBusy(false);
    reload();
  }

  function authorize() {
    setError(undefined);
    const popup = window.open("about:blank", "_blank", "popup,width=500,height=700");
    if (!popup) {
      resetFields();
      return setError("pluginPopupBlocked");
    }
    setBusy(true);
    let started = false;
    function stop() {
      window.clearInterval(watch);
      window.clearTimeout(expiry);
      window.removeEventListener("message", returned);
      cancel.current = null;
      popup?.close();
    }
    function finish() {
      if (cancel.current !== stop) return;
      stop();
      // The callback and a manually closed popup look alike. Only the stored grant proves consent.
      void review();
    }
    function returned(event: MessageEvent) {
      if (started && popup && receiveOauthPopupMessage(event, popup, window.location.origin)) finish();
    }
    const watch = window.setInterval(() => { if (started && popup.closed) finish(); }, 400);
    const expiry = window.setTimeout(() => {
      stop();
      setBusy(false);
      setError("pluginLoginExpired");
      reload();
    }, 10 * 60_000);
    cancel.current = stop;
    window.addEventListener("message", returned);
    void post({ action: "oauth", version: service.version,
      ...(method === "registered" && { registration: { clientId: identifier, clientSecret: secret } }),
    }).then(({ status, body }) => {
      if (cancel.current !== stop) return reload();
      if (status !== 200 || typeof body.authorizationUrl !== "string" || !/^https?:\/\//.test(body.authorizationUrl)) {
        stop();
        return fail(body.error);
      }
      started = true;
      if (popup.closed) return finish();
      popup.location.href = body.authorizationUrl;
    });
    resetFields();
  }

  const allowed = view?.tools.filter(tool => tool.mode !== "off").length ?? 0;
  const turningOff = screen === "tools" && service.enabled && !!view?.tools.length && allowed === 0;
  async function save() {
    if (turningOff) {
      setError(undefined);
      setScreen("disable");
      return;
    }
    if (screen === "login" && browser) return authorize();
    setBusy(true);
    setError(undefined);
    const payload = screen === "login" ? { action: "key", version: service.version, value: secret, ...(field && { header: identifier }) }
      : screen === "disable" ? { action: "disable", version: service.version }
      : { action: "allow", review: view?.review, external: view?.external,
        choices: view?.tools.filter(tool => tool.mode !== "off").map(({ actionId, mode }) => ({ actionId, mode })) };
    resetFields();
    const result = await post(payload);
    if (result.status !== 200) return fail(result.body.error);
    if (screen === "login") return review();
    if (screen === "tools") {
      setBusy(false);
      setScreen("ready");
      return;
    }
    toast.success(t("pluginDisabled", { name }));
    close();
  }

  const submit = turningOff ? "pluginConfirmStop" : screen === "tools" ? "pluginAllowTools" : screen === "disable" ? "pluginStopService"
    : browser ? "pluginSignInNow" : "pluginSelectTools";
  const valid = screen === "tools" ? (allowed > 0 || turningOff) && error !== "pluginServiceChanged"
    : screen !== "login" || method === "oauth" || (secret.trim() && (!field || identifier.trim()));
  return <div className="mt-2 flex flex-wrap gap-2">
    {reviewable && <Button size="sm" onClick={() => { setScreen("tools"); void review(); }}>{t("pluginSelectTools")}</Button>}
    {status !== "enabled" && <Button size="sm" variant={reviewable ? "outline" : "default"}
      onClick={() => { onLogin?.(); setScreen("login"); }}>{t(reviewable ? "pluginChangeLogin" : "pluginSignInNow")}</Button>}
    {service.enabled && <Button size="sm" variant="outline" onClick={() => setScreen("disable")}>{t("pluginStopService")}</Button>}
    <Dialog open={!!screen} onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto [overflow-wrap:anywhere] sm:max-w-lg">
        {screen === "ready" && view ? <ServiceReady orgId={orgId} name={name} domain={domain} external={view.external} close={close} /> : <>
        <DialogHeader className="pr-8">
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription><bdi className="font-medium text-foreground">{domain}</bdi><br />
            {t(screen === "disable" ? "pluginStopNote" : screen === "tools" ? "pluginToolNote" : "pluginLoginNote")}
          </DialogDescription>
        </DialogHeader>
        {screen === "login" && <fieldset className="grid min-w-0 gap-3" disabled={busy}>
          <label className="grid gap-1">{t("mcpAuth")}
            <select className={selectStyle} value={method} onChange={e => {
              resetFields();
              setError(undefined);
              setMethod(e.currentTarget.value as keyof typeof methods);
            }}>
              {Object.entries(methods).map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
            </select>
          </label>
          {method === "registered" && <div className="grid min-w-0 gap-1 text-muted-foreground">
            {domain === "mcp.box.com" ? <>
              <p>{t("pluginBoxSetup")}</p>
              <p>{t("pluginBoxRedirect")}</p>
              <a href="https://developer.box.com/guides/box-mcp/setup" target="_blank" rel="noopener noreferrer"
                className="inline-flex w-fit items-center gap-1 text-foreground underline underline-offset-4">
                {t("pluginBoxGuide")}<ArrowUpRight className="size-4 shrink-0" aria-hidden />
              </a>
            </> : <p>{t("pluginRedirect")}</p>}
            <code className="select-all text-foreground">{service.redirectUrl}</code>
          </div>}
          {field && <label className="grid gap-1">{method === "registered" ? "Client ID" : t("mcpHeaderName")}
            <Input autoComplete="off" value={identifier} placeholder={method === "header" ? "X-API-Key" : undefined}
              onChange={e => setIdentifier(e.target.value)} /></label>}
          {method !== "oauth" && <label className="grid gap-1">{method === "registered" ? "Client Secret" : t(method === "header" ? "pluginKey" : "mcpToken")}
            <Input type="password" autoComplete="new-password" value={secret} onChange={e => setSecret(e.target.value)} /></label>}
        </fieldset>}
        {screen === "tools" && view && <>
          {!view.tools.length && <p>{t("pluginNoTools")}</p>}
          {!!view.tools.length && <ToolChoices tools={view.tools} busy={busy} onChange={tools => setView({ ...view, tools })} />}
          {view.externalOffered && <label className="flex items-center gap-2">
            <input type="checkbox" disabled={busy} checked={view.external} onChange={e => setView({ ...view, external: e.target.checked })} />
            {t("mcpExternalChannelsLabel")}</label>}
        </>}
        {screen === "tools" && view && !!view.tools.length && <p role="status" className="text-sm font-medium">
          {t("pluginToolCount", { count: String(allowed) })}
        </p>}
        {error && <p role="alert" className="text-destructive">{t(error)}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy && (screen !== "login" || !browser)} onClick={close}>{t("cancel")}</Button>
          <Button disabled={busy || !valid} onClick={() => void save()}>
            {busy && <LoaderCircle className="animate-spin" />}{t(submit)}
          </Button>
        </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}

// Use our own examples only. A publisher's tool descriptions, URLs and account details never become draft text.
function ServiceReady({ orgId, name, domain, external, close }: {
  orgId: string; name: string; domain: string; external: boolean; close: () => void;
}) {
  const { t } = useLocale();
  const examples = domain === "mcp.shippo.com"
    ? [t("pluginTryRates"), t("pluginTryTracking"), t("pluginTryAddress")]
    : [t("pluginTryTools"), t("pluginTryTasks"), t("pluginTryApproval")];
  const clicked = (destination: "chat" | "chat_example") =>
    trackProductEvent("waka_plugin_link_clicked", { org_id: orgId, destination });
  return <>
    <DialogHeader className="pr-8 text-left">
      <DialogTitle>{t("pluginReadyTitle", { name })}</DialogTitle>
      <DialogDescription>{t(external ? "pluginReadyExternal" : "pluginReadyTeam")}</DialogDescription>
    </DialogHeader>
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{t("pluginDraftNote")}</p>
      <div className="divide-y overflow-hidden rounded-xl border">
        {examples.map(example => <Link key={example} href={"/chat?prompt=" + encodeURIComponent(example)} prefetch={false}
          onClick={() => clicked("chat_example")}
          className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-accent focus-visible:underline">
          <span>{example}</span><ArrowUpRight className="size-4 shrink-0" aria-hidden />
        </Link>)}
      </div>
    </div>
    <DialogFooter>
      <Button variant="outline" onClick={close}>{t("pluginReturn")}</Button>
      <Link href="/chat" onClick={() => clicked("chat")} className={buttonVariants()}>{t("pluginTryChat")}</Link>
    </DialogFooter>
  </>;
}

const groups = [
  ["read", "pluginToolRead", Eye],
  ["write", "pluginToolWrite", Pencil],
  ["destructive", "pluginToolDestructive", TriangleAlert],
  ["unknown", "pluginToolUnknown", CircleHelp],
] as const;

function ToolChoices({ tools, busy, onChange }: {
  tools: Review["tools"]; busy: boolean; onChange: (tools: Review["tools"]) => void;
}) {
  const { t } = useLocale();
  const [original] = React.useState(tools);
  const [search, setSearch] = React.useState("");
  const needle = search.trim().toLowerCase();
  const visible = tools.filter(tool => tool.actionId.toLowerCase().includes(needle) || tool.description.toLowerCase().includes(needle));
  const count = visible.length;
  const changed = tools.some((tool, i) => tool.mode !== original[i]?.mode);
  function setMode(selection: Review["tools"], mode: ToolPolicyMode) {
    // Only the search results change, but the service always receives the full selection on confirmation.
    const selected = new Set(selection);
    onChange(tools.map(tool => selected.has(tool) ? { ...tool, mode } : tool));
  }
  return <>
    {visible.some(tool => tool.isNew) && <p className="text-2sm text-muted-foreground">{t("pluginNewToolsNote")}</p>}
    <Input type="search" value={search} onChange={event => setSearch(event.target.value)}
      placeholder={t("connectorToolSearch")} aria-label={t("connectorToolSearch")} />
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={busy || !count} onClick={() => setMode(visible, "auto")}>
        {t("pluginBulkAuto", { count: String(count) })}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={busy || !count} onClick={() => setMode(visible, "ask")}>
        {t("pluginBulkAsk", { count: String(count) })}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={busy || !count} onClick={() => setMode(visible, "off")}>
        {t("pluginBulkOff", { count: String(count) })}
      </Button>
      <Button type="button" variant="ghost" size="sm" className="h-auto whitespace-normal" disabled={busy || !changed} onClick={() => onChange(original)}>
        {t("pluginUndoTools")}
      </Button>
    </div>
    {!count && <p className="text-muted-foreground">{t("connectorToolEmpty")}</p>}
    {groups.map(([impact, title, Icon]) => {
      const items = visible.filter(tool => (tool.impact ?? "unknown") === impact);
      if (!items.length) return null;
      return <section key={impact} className="min-w-0 space-y-2" aria-label={t(title)}>
        <h3 className="flex items-center gap-2 font-semibold">
          <Icon aria-hidden className="size-4 shrink-0" />{t(title)}
          <span className="ml-auto font-normal text-muted-foreground">{items.length}</span>
        </h3>
        <ul className="divide-y rounded-xl border">{items.map(tool =>
          <li className="flex flex-wrap items-center gap-2 p-3" key={tool.actionId}>
            <span className="min-w-0 flex-[1_1_12rem]"><bdi className="font-medium">{tool.actionId}</bdi>
              {tool.isNew && <span className="ml-2 inline-block rounded-full bg-accent px-2 text-xs font-semibold text-accent-foreground">{t("pluginNewTool")}</span>}
              {tool.description && <bdi className="mt-1 block text-2sm text-muted-foreground">{tool.description}</bdi>}</span>
            <select className={selectStyle} disabled={busy} aria-label={tool.actionId} value={tool.mode}
              onChange={e => setMode([tool], e.currentTarget.value as ToolPolicyMode)}>
              {Object.entries(modes).map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
            </select>
          </li>)}</ul>
      </section>;
    })}
  </>;
}
