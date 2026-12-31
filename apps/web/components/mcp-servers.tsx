"use client";

import { openCatalogItem, useCatalogSearch } from "@/lib/analytics/catalog-interactions";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown, Code, PackagePlus, Plus, Server, X } from "lucide-react";
import { toast } from "sonner";

import { CustomApiDialog } from "./custom-api-form";
import { ToolPolicyTable } from "./tool-policy-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import type { CustomApiView } from "@/lib/custom-api";
import { useConnectorBreadcrumbs, FormFailure } from "@/components/connector-shared";
import { EmptyState } from "@/components/empty-state";
import { Breadcrumb, PageLoadError } from "@/components/page-header";
import { SettingRow, SwitchRow } from "@/components/settings-panel";
import { saveResult, useSettingSaves } from "@/hooks/use-setting-saves";
import { PersonAvatar } from "@/components/person-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type { McpAuthType, McpServerView, McpTestResult } from "@/lib/api/mcp-servers";
import { sendJson, addMcpServerRequest, deleteMcpServerRequest, fetchMcpServers, mcpToolsUrl, startMcpOAuthRequest, testMcpServerRequest, updateMcpServerRequest } from "@/lib/api/real-client";
import { dayText } from "@/lib/dates";
import { errorCopyKey } from "@/lib/error-copy";
import { receiveOauthPopupMessage } from "@/lib/connector-oauth-popup";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { useDemo } from "@/lib/state";
import { visibleEmail } from "@/lib/utils";

/**
 * The Custom tab lists team and personal REST APIs and MCP servers.
 * Admins manage team servers; members can manage their own personal servers when allowed by team settings.
 */

type ListBody = {
  canManage: boolean;
  canAddPersonal?: boolean;
  allowMemberCustomTools?: boolean;
  externalPermissionsEnabled?: boolean;
  servers: McpServerView[];
};
type AuthChoice = McpAuthType | "keep";
type HeaderDraft = { name: string; value: string };

const PANEL = "divide-y divide-border overflow-hidden rounded-xl border border-border bg-card";
const GRID_CLASS = "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3";

function isListBody(value: unknown): value is ListBody {
  return Boolean(value && typeof value === "object" && Array.isArray((value as ListBody).servers));
}

/** Read the custom MCP servers this member sees: the team's and their own. */
export function useMcpServers() {
  const { organizationId } = useDemo();
  const [body, setBody] = React.useState<ListBody | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [revision, setRevision] = React.useState(0);
  React.useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    void fetchMcpServers(organizationId).then((res) => {
      if (cancelled) return;
      if (res.status !== 200 || !isListBody(res.body)) {
        setError(typeof res.body?.error === "string" ? res.body.error : "request_failed");
        return;
      }
      setError(null);
      setBody(res.body);
    });
    return () => {
      cancelled = true;
    };
  }, [organizationId, revision]);
  return { body, error, reload: () => setRevision((value) => value + 1) };
}

export function AddCustom({
  reload,
  install,
  inline = false,
  canAddTeam = true,
  canAddPersonal = false,
}: {
  reload: () => void;
  install?: () => void;
  inline?: boolean;
  canAddTeam?: boolean;
  canAddPersonal?: boolean;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const [adding, setAdding] = React.useState<"api" | "mcp" | null>(null);
  const canChooseScope = canAddTeam && canAddPersonal;
  const defaultScope: "team" | "personal" = canAddTeam ? "team" : "personal";
  function done(path: string) {
    setAdding(null);
    reload();
    router.push(path);
  }
  const item = (open: () => void, Icon: typeof Code, label: string, hint: string) => (
    <DropdownMenuItem className="items-start gap-3 py-2" aria-label={label} aria-description={hint} onClick={open}>
      <Icon aria-hidden className="mt-0.5" />
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        <span className="block text-2sm text-muted-foreground">{hint}</span>
      </span>
    </DropdownMenuItem>
  );
  return <>
    {inline ? <>
      {install && <Button variant="outline" className="h-auto max-w-full whitespace-normal" onClick={install}><PackagePlus aria-hidden />{t("pluginImport")}</Button>}
      <Button variant="outline" onClick={() => setAdding("api")}><Code aria-hidden />API</Button>
      <Button variant="outline" onClick={() => setAdding("mcp")}><Server aria-hidden />{t("customServer")}</Button>
    </> : <DropdownMenu>
      <DropdownMenuTrigger render={<Button />}><Plus aria-hidden />{t(install ? "pluginDirectoryAdd" : "customAdd")}<ChevronDown aria-hidden data-icon="inline-end" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-(--available-width)">
        {install && item(install, PackagePlus, t("pluginImport"), t("pluginReadOnly"))}
        {item(() => setAdding("api"), Code, "API", t("customApiHint"))}
        {item(() => setAdding("mcp"), Server, t("customServer"), t("customServerHint"))}
      </DropdownMenuContent>
    </DropdownMenu>}
    {adding === "api" && (
      <CustomApiDialog
        canChooseScope={canChooseScope}
        defaultScope={defaultScope}
        onClose={() => setAdding(null)}
        onSaved={api => done("/connector/api/" + api.id)}
      />
    )}
    {adding === "mcp" && (
      <McpServerDialog
        canChooseScope={canChooseScope}
        defaultScope={defaultScope}
        onClose={() => setAdding(null)}
        onSaved={server => done("/connector/mcp/" + server.id)}
      />
    )}
  </>;
}

export function useCustomApis() {
  const { organizationId } = useDemo();
  const [result, setResult] = React.useState<{ org: string; apis: CustomApiView[] | null; canAddPersonal?: boolean; allowMemberCustomTools?: boolean }>();
  const [revision, setRevision] = React.useState(0);
  React.useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    void sendJson(`/api/orgs/${organizationId}/custom-apis`, "GET").then(({ body }) => {
      if (!cancelled) {
        setResult({
          org: organizationId,
          apis: Array.isArray(body.apis) ? body.apis : null,
          canAddPersonal: typeof body.canAddPersonal === "boolean" ? body.canAddPersonal : undefined,
          allowMemberCustomTools: typeof body.allowMemberCustomTools === "boolean" ? body.allowMemberCustomTools : undefined,
        });
      }
    });
    return () => { cancelled = true; };
  }, [organizationId, revision]);
  const current = result?.org === organizationId ? result : undefined;
  return {
    apis: current?.apis,
    canAddPersonal: current?.canAddPersonal,
    allowMemberCustomTools: current?.allowMemberCustomTools,
    reload: () => setRevision(n => n + 1),
  };
}

/** The custom servers and APIs whose name or address has the text. */
export function matchCustom(query: string, servers: readonly McpServerView[], apis: readonly CustomApiView[]) {
  const needle = query.trim().toLowerCase();
  return {
    servers: servers.filter((server) => `${server.name} ${server.url}`.toLowerCase().includes(needle)),
    apis: apis.filter((api) => `${api.name} ${api.baseUrl}`.toLowerCase().includes(needle)),
  };
}

export function CustomList({ query, state, rest, pluginCount = 0, onClear }: {
  pluginCount?: number; onClear?: () => void;
  query: string; state: ReturnType<typeof useMcpServers>; rest: ReturnType<typeof useCustomApis>;
}) {
  const { t } = useLocale();
  const { body, error, reload } = state;
  const { organizationId } = useDemo();
  const needle = query.trim().toLowerCase();
  const { servers, apis } = matchCustom(query, body?.servers ?? [], rest.apis ?? []);
  useCatalogSearch("custom", organizationId, needle, null, body && rest.apis && !error ? servers.length + apis.length + pluginCount : null);
  if (error) return <PageLoadError error={error} onRetry={reload} />;
  if (rest.apis === null) return <PageLoadError message={t("connectorLoadError")} onRetry={rest.reload} />;
  if (!body || !rest.apis) return <ListSkeleton />;
  if (!servers.length && !apis.length) return pluginCount ? null : (
    <EmptyState title={t(needle ? "connectorNoResults" : "customEmpty")}
      action={needle && onClear ? <Button type="button" variant="outline" onClick={onClear}>{t("clear")}</Button> : undefined} />
  );
  const personalApis = apis.filter(api => api.scope === "personal");
  const teamApis = apis.filter(api => api.scope !== "personal");
  const personalServers = servers.filter(server => server.scope === "personal");
  const teamServers = servers.filter(server => server.scope !== "personal");
  const hasPersonal = personalApis.length > 0 || personalServers.length > 0;
  // The heading above them says whose they are, so the cards do not.
  const renderGrid = (sectionApis: CustomApiView[], sectionServers: McpServerView[], offset: number) => (
    <div className={GRID_CLASS}>
      {sectionApis.map((api, index) => (
        <Link key={api.id} href={"/connector/api/" + api.id}
          onNavigate={() => openCatalogItem("custom_api", offset + index, needle ? "search" : "browse", organizationId)}
          className="flex min-h-[92px] min-w-0 cursor-default items-start gap-3.5 rounded-xl border border-border bg-card px-4 py-3.5 hover:bg-row-hover focus-visible:outline-ring">
          <Code aria-hidden className="size-10 shrink-0 rounded-lg bg-muted p-2 text-muted-foreground" />
          <span className="flex min-w-0 flex-col gap-1">
            <span className="truncate text-[15px] font-medium">{api.name}</span>
            <span className="truncate text-[13px] text-muted-foreground">{hostOf(api.baseUrl)}</span>
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="outline">REST API</Badge>
              {body.externalPermissionsEnabled && api.scope === "team" && api.allowExternalChannels && <Badge variant="outline">{t("externalChannelBadge")}</Badge>}
              {!api.enabled ? t("mcpDisabled") : api.pausedByAdmin ? <span className="text-warning">{t("customPausedByAdmin")}</span> : !api.connected ? t("apiPending") : null}
            </span>
          </span>
        </Link>
      ))}
      {sectionServers.map((server, index) => (
        <McpServerCard
          onOpen={() => openCatalogItem("custom_mcp", offset + sectionApis.length + index, needle ? "search" : "browse", organizationId)}
          key={server.id}
          server={server}
          showExternal={Boolean(body.externalPermissionsEnabled)}
        />
      ))}
    </div>
  );
  if (!hasPersonal) return renderGrid(teamApis, teamServers, 0);
  const hasTeam = teamApis.length > 0 || teamServers.length > 0;
  return (
    <div className="space-y-8">
      <section aria-labelledby="custom-personal-heading" className="space-y-3">
        <h2 id="custom-personal-heading" className="text-base font-semibold text-foreground">{t("customPersonalSection")}</h2>
        {renderGrid(personalApis, personalServers, 0)}
      </section>
      {hasTeam ? (
        <section aria-labelledby="custom-team-heading" className="space-y-3">
          <h2 id="custom-team-heading" className="text-base font-semibold text-foreground">{t("customTeamSection")}</h2>
          {renderGrid(teamApis, teamServers, personalApis.length + personalServers.length)}
        </section>
      ) : null}
    </div>
  );
}

function McpServerCard({ server, showExternal, onOpen }: { onOpen: () => void; server: McpServerView; showExternal: boolean }) {
  const { t } = useLocale();
  return (
    <Link
      onNavigate={onOpen}
      href={`/connector/mcp/${encodeURIComponent(server.id)}`}
      className="flex min-h-[92px] w-full cursor-default items-start gap-3.5 rounded-xl border border-border bg-card px-4 py-3.5 text-left transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:hover:bg-accent"
    >
      <McpServerIcon icons={server.icons} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[15px] font-medium text-foreground">{server.name}</span>
        <span className="truncate text-[13px] text-muted-foreground">{hostOf(server.url)}</span>
        <span className="flex min-w-0 items-center gap-2 pt-0.5">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span className="border border-border px-1.5 text-[11px] leading-[18px] text-muted-foreground">{t(authLabelKey(server.auth.type))}</span>
            {showExternal && server.scope === "team" && server.allowExternalChannels ? (
              <Badge variant="outline">{t("externalChannelBadge")}</Badge>
            ) : null}
          </span>
          {!server.enabled ? (
            <span className="shrink-0 text-[13px] font-medium text-muted-foreground">{t("mcpDisabled")}</span>
          ) : server.pausedByAdmin ? (
            <span className="shrink-0 text-[13px] font-medium text-warning">{t("customPausedByAdmin")}</span>
          ) : server.auth.type === "oauth" && !server.auth.authorized ? (
            <span className="shrink-0 text-[13px] font-medium text-warning">{t("mcpOAuthNotAuthorized")}</span>
          ) : null}
        </span>
      </span>
    </Link>
  );
}

/** Above a member's own server or API while an admin has personal ones turned off. It says what still works, so nothing below it has to. */
export function PausedNotice() {
  const { t } = useLocale();
  return (
    <p role="status" className="rounded-lg border border-warning-dot/40 bg-warning-bg px-4 py-3 text-sm text-warning">
      {t("customPausedByAdminHint")}
    </p>
  );
}

/** /connector/mcp/[id]: live connection status and tools, details, and admin settings. */
export function McpServerDetailView({ id }: { id: string }) {
  const { t, locale } = useLocale();
  const { organizationId } = useDemo();
  const router = useRouter();
  const { body, error, reload } = useMcpServers();
  const [editing, setEditing] = React.useState(false);
  const { saves, save } = useSettingSaves();
  const [confirming, setConfirming] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string>();
  const [authorizing, setAuthorizing] = React.useState(false);
  const stopAuthorize = React.useRef<(() => void) | null>(null);
  React.useEffect(() => () => stopAuthorize.current?.(), []);
  const crumbs = useConnectorBreadcrumbs(true);
  const server = body?.servers.find((item) => item.id === id) ?? null;
  const paused = Boolean(server?.pausedByAdmin);
  // A paused server is not tested: the answer would always be that it is paused.
  const probe = useProbe(
    organizationId && server && !paused ? { id: server.id } : null,
    server ? `${server.id}:${server.url}:${server.auth.type}:${server.auth.headerNames.join(",")}:${server.auth.authorized ?? ""}` : "",
  );

  if (!body || !server) {
    return (
      <div className="w-full space-y-6">
        <Breadcrumb items={crumbs} />
        {error ? (
          <PageLoadError error={error} onRetry={reload} />
        ) : body ? (
          <p className="text-sm text-muted-foreground">{t("mcpNotFound")}</p>
        ) : (
          <DetailSkeleton />
        )}
      </div>
    );
  }

  const canManage = server.canManage;
  const isPersonal = server.scope === "personal";
  // The owner can still look at a paused server and delete it. The server refuses anything else.
  const canEdit = canManage && !paused;
  // A successful test also tells which icon the server declares for itself.
  const declaredIcon = probe.state === "done" && probe.result.ok ? probe.result.server?.icon : undefined;
  const fail = (title: TranslationKey, code: unknown, params?: Record<string, string>) =>
    toast.error(t(title, params), { description: t(errorCopyKey(code)) });

  const change = (key: "enabled" | "allowExternalChannels", value: boolean) => {
    if (organizationId && canEdit) void save(key, async () => saveResult(await updateMcpServerRequest(organizationId, server.id, { [key]: value })), reload);
  };

  const remove = async () => {
    if (!organizationId || !canManage) return;
    setDeleting(true);
    setDeleteError(undefined);
    const res = await deleteMcpServerRequest(organizationId, server.id);
    setDeleting(false);
    if (res.status !== 200) return setDeleteError(t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status })));
    toast.success(t("mcpToastDeleted", { name: server.name }));
    router.push("/connector?tab=mcp");
  };

  /**
   * Authorize in a popup, like connector OAuth: open it synchronously (so the browser allows it), ask the server for the
   * authorization URL, and send the popup there. When the popup comes back to /connector/callback or is closed, read the
   * server again; only its saved state says whether authorization worked.
   */
  const authorize = () => {
    if (!organizationId || !canEdit || authorizing) return;
    const popup = window.open("about:blank", "waka-mcp-oauth", "popup,width=500,height=700");
    if (!popup) {
      fail("mcpOAuthFailed", "popup_blocked");
      return;
    }
    setAuthorizing(true);
    let settled = false;
    const stop = () => {
      settled = true;
      window.clearInterval(watch);
      window.removeEventListener("message", onMessage);
      if (stopAuthorize.current === stop) stopAuthorize.current = null;
    };
    const finish = async () => {
      if (settled) return;
      stop();
      popup.close();
      const res = await fetchMcpServers(organizationId);
      setAuthorizing(false);
      const fresh = isListBody(res.body) ? res.body.servers.find((item) => item.id === server.id) : undefined;
      if (fresh?.auth.authorized) toast.success(t("mcpOAuthDone", { name: server.name }));
      else fail("mcpOAuthFailed", "oauth_incomplete");
      reload();
    };
    const onMessage = (event: MessageEvent) => {
      if (!settled && receiveOauthPopupMessage(event, popup, window.location.origin)) void finish();
    };
    const watch = window.setInterval(() => {
      if (!settled && popup.closed) void finish();
    }, 400);
    stopAuthorize.current = stop;
    window.addEventListener("message", onMessage);
    void startMcpOAuthRequest(organizationId, server.id).then((res) => {
      if (settled) return;
      const target = typeof res.body?.authorizationUrl === "string" ? res.body.authorizationUrl : null;
      if (res.status !== 200 || !target || !/^https?:\/\//.test(target)) {
        stop();
        popup.close();
        setAuthorizing(false);
        fail("mcpOAuthFailed", typeof res.body?.error === "string" ? res.body.error : { status: res.status });
        return;
      }
      popup.location.href = target;
    });
  };

  const row = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-1.5 px-5 py-3.5 sm:flex-row sm:items-center sm:gap-6">
      <dt className="text-sm text-muted-foreground sm:w-40 sm:shrink-0">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm text-foreground">{value}</dd>
    </div>
  );

  return (
    <div className="w-full space-y-8">
      <Breadcrumb items={crumbs} current={server.name} />
      <div className="flex min-w-0 items-center gap-4">
        <McpServerIcon icons={declaredIcon ? [declaredIcon, ...server.icons] : server.icons} className="size-12" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h1 className="truncate text-[26px] leading-tight font-semibold tracking-[-0.01em] text-foreground">{server.name}</h1>
            {isPersonal ? <Badge variant="secondary">{t("customScopePersonal")}</Badge> : null}
            {!server.enabled ? <Badge variant="secondary">{t("mcpDisabled")}</Badge>
              : paused ? <Badge variant="outline">{t("customPausedByAdmin")}</Badge> : <Badge variant="success">{t("mcpEnabled")}</Badge>}
            {body.externalPermissionsEnabled && !isPersonal && server.allowExternalChannels ? (
              <Badge variant="outline">{t("externalChannelBadge")}</Badge>
            ) : null}
          </div>
          <p className="truncate text-sm text-muted-foreground">{server.url}</p>
        </div>
        {canEdit ? (
          <Button type="button" variant="outline" className="shrink-0" onClick={() => setEditing(true)}>
            {t("mcpEdit")}
          </Button>
        ) : null}
      </div>

      {paused ? <PausedNotice /> : null}

      <section aria-labelledby="mcp-tools" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="mcp-tools" className="text-base font-semibold text-foreground">
            {t("mcpTools")}
          </h2>
          <Button type="button" variant="outline" size="sm" disabled={paused || probe.state === "testing"} onClick={probe.run}>
            {t("mcpRetest")}
          </Button>
        </div>
        <ProbeResult probe={probe} />
        {organizationId && (paused || probe.state === "done") ? (
          <ToolPolicyTable url={mcpToolsUrl(organizationId, server.id)} help={t("mcpToolHelp")} readOnly={t("apiToolReadOnly")} paused={paused}
            unreachable={paused ? t("customPausedByAdmin") : probe.state === "done" && !probe.result.ok ? t("mcpToolUnreachable") : undefined} />
        ) : null}
      </section>

      <dl className={PANEL}>
        {row(
          t("mcpAuth"),
          server.auth.type === "oauth" && canManage ? (
            <span className="flex min-w-0 items-center justify-between gap-3">
              <span className="min-w-0 truncate">{authText(server, t)}</span>
              <Button type="button" variant={server.auth.authorized ? "outline" : "default"} size="sm" className="shrink-0" disabled={authorizing || paused} onClick={authorize}>
                {t(server.auth.authorized ? "mcpOAuthReauthorize" : "mcpOAuthAuthorize")}
              </Button>
            </span>
          ) : (
            authText(server, t)
          ),
        )}
        {row(
          t("connectorAccessAddedBy"),
          server.addedBy ? (
            <span className="flex min-w-0 items-center gap-2.5">
              <PersonAvatar id={server.addedBy.email} label={server.addedBy.name || visibleEmail(server.addedBy.email)} className="size-7 text-xs" />
              <span className="min-w-0">
                <span className="block truncate font-medium">{server.addedBy.name}</span>
                <span className="block truncate text-[13px] text-muted-foreground">{visibleEmail(server.addedBy.email)}</span>
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">{t("connectorAddedByUnknown")}</span>
          ),
        )}
        {row(t("connectorAccessAddedAt"), dayText(server.addedAt, locale))}
      </dl>

      <section aria-labelledby="mcp-settings" className="space-y-3">
        <h2 id="mcp-settings" className="text-base font-semibold text-foreground">
          {t("connectorTabSettings")}
        </h2>
        {!canManage ? <p className="text-[13px] text-muted-foreground">{t("mcpMemberHint")}</p> : null}
        {isPersonal ? <p className="text-[13px] text-muted-foreground">{t("customPersonalDirectOnlyHint")}</p> : null}
        <div className={PANEL}>
          <SwitchRow label={t("mcpEnable")} checked={server.enabled} disabled={!canEdit || saves.enabled?.status === "saving"} save={saves.enabled}
            onChange={(on) => change("enabled", on)} />
          {body.externalPermissionsEnabled && !isPersonal ? (
            <SwitchRow label={t("mcpExternalChannelsLabel")} hint={t("mcpExternalChannelsHint")} checked={server.allowExternalChannels}
              disabled={!canEdit || saves.allowExternalChannels?.status === "saving"} save={saves.allowExternalChannels} onChange={(on) => change("allowExternalChannels", on)} />
          ) : null}
          <SettingRow control="button" label={t("mcpDelete")} hint={!confirming ? undefined : (
            <>
              <p>{t("mcpDeleteConfirm")}</p>
              {deleteError ? <div className="mt-1.5"><FormFailure title={t("apiDeleteFailed")} reason={deleteError} /></div> : null}
            </>
          )}>
            {confirming ? (
              <div role="status" className="flex gap-2">
                <Button type="button" variant="outline" disabled={deleting} onClick={() => setConfirming(false)}>
                  {t("cancel")}
                </Button>
                <Button type="button" variant="destructive" disabled={!canManage || deleting} autoFocus onClick={() => void remove()}>
                  {t("mcpDeleteConfirmBtn")}
                </Button>
              </div>
            ) : (
              <Button type="button" variant="destructive" disabled={!canManage} onClick={() => setConfirming(true)}>
                {t("mcpDelete")}
              </Button>
            )}
          </SettingRow>
        </div>
      </section>

      {editing ? (
        <McpServerDialog
          server={server}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Dialog for adding or editing a server. In edit mode, Keep unchanged omits auth and reuses saved credentials for
 * testing and saving.
 * Test connection probes the form values without saving.
 */
function McpServerDialog({
  server,
  canChooseScope = false,
  defaultScope = "team",
  onClose,
  onSaved,
}: {
  server?: McpServerView;
  canChooseScope?: boolean;
  defaultScope?: "team" | "personal";
  onClose: () => void;
  onSaved: (server: McpServerView) => void;
}) {
  const { t } = useLocale();
  const { organizationId } = useDemo();
  const [name, setName] = React.useState(server?.name ?? "");
  const [url, setUrl] = React.useState(server?.url ?? "");
  const [scope, setScope] = React.useState<"team" | "personal">(server?.scope ?? defaultScope);
  const [auth, setAuth] = React.useState<AuthChoice>(server ? "keep" : "none");
  const [token, setToken] = React.useState("");
  const [headers, setHeaders] = React.useState<HeaderDraft[]>([{ name: "", value: "" }]);
  const [saving, setSaving] = React.useState(false);
  /** Why the last test or save did not go through. */
  const [failure, setFailure] = React.useState<{ title: TranslationKey; reason: string } | null>(null);
  const [probe, setProbe] = React.useState<ProbeState | { state: "idle" }>({ state: "idle" });

  const authPayload = (): unknown => {
    if (auth === "keep") return undefined;
    if (auth === "none") return { type: "none" };
    if (auth === "bearer") return { type: "bearer", token };
    if (auth === "oauth") return { type: "oauth" };
    return { type: "headers", headers: headers.filter((item) => item.name.trim() || item.value.trim()) };
  };
  const payload = () => {
    const body: Record<string, unknown> = { name, url, ...(!server ? { scope } : {}) };
    const authBody = authPayload();
    if (authBody !== undefined) body.auth = authBody;
    return body;
  };

  const test = async () => {
    if (!organizationId) return;
    setFailure(null);
    setProbe({ state: "testing" });
    const authBody = authPayload();
    const res = await testMcpServerRequest(organizationId, {
      manual: true,
      ...(server ? { id: server.id } : {}),
      url,
      ...(authBody !== undefined ? { auth: authBody } : {}),
    });
    if (res.status !== 200) {
      setProbe({ state: "idle" });
      setFailure({ title: "mcpTestFailed", reason: t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status })) });
      return;
    }
    setProbe({ state: "done", result: res.body as unknown as McpTestResult });
  };

  const save = async () => {
    if (!organizationId || saving) return;
    setFailure(null);
    setSaving(true);
    const res = server ? await updateMcpServerRequest(organizationId, server.id, payload()) : await addMcpServerRequest(organizationId, payload());
    setSaving(false);
    const saved = res.body?.server as McpServerView | undefined;
    if ((res.status !== 200 && res.status !== 201) || !saved) {
      const reason = res.body?.error === "name_taken" && typeof res.body.pluginName === "string"
        ? t("pluginServiceNameTaken", { plugin: res.body.pluginName })
        : t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status }));
      setFailure({ title: "connectorErrorSave", reason });
      return;
    }
    toast.success(server ? t("connectorToastSaved") : t("mcpToastAdded", { name: saved.name }));
    onSaved(saved);
  };

  // Credentials cannot be reused after changing the hostname (the server rejects this too); authentication must be entered again.
  const authRequired = Boolean(server && server.auth.type !== "none" && server.auth.type !== "oauth" && auth === "keep" && originOf(url) !== originOf(server.url));
  // An OAuth grant belongs to one URL: the server drops it when the URL changes, so the admin authorizes again after saving.
  const reauthorize = Boolean(server && server.auth.type === "oauth" && auth === "keep" && url.trim() !== server.url);
  // OAuth needs authorizing before anything can be tested; a saved grant can be tested only at its own URL.
  const testable = auth !== "oauth" && !reauthorize;
  const canSubmit =
    !authRequired &&
    name.trim().length > 0 &&
    url.trim().length > 0 &&
    (auth !== "bearer" || token.trim().length > 0) &&
    (auth !== "headers" || headers.some((item) => item.name.trim() && item.value.trim()));

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[min(90vh,44rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-3.5">
            <McpServerIcon icons={server?.icons ?? []} className="size-11" />
            <div className="min-w-0 space-y-1">
              <DialogTitle>{server ? t("mcpEditTitle", { name: server.name }) : t("mcpAdd")}</DialogTitle>
              <DialogDescription className="sr-only">{t("mcpAdd")}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form
          id="mcp-server-form"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field id="mcp-name" label={t("mcpName")}>
            <Input id="mcp-name" value={name} maxLength={40} autoComplete="off" autoFocus={!server} required onChange={(event) => setName(event.target.value)} />
          </Field>
          {!server && canChooseScope ? (
            <Field id="mcp-scope" label={t("connectorScopeLabel")}>
              <Select value={scope} onValueChange={(value) => setScope(value === "personal" ? "personal" : "team")}>
                <SelectTrigger id="mcp-scope" className="w-full">
                  <SelectValue>{(value) => t(value === "personal" ? "customScopePersonal" : "customScopeTeam")}</SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  <SelectItem value="team">{t("customScopeTeam")}</SelectItem>
                  <SelectItem value="personal">{t("customScopePersonal")}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[13px] text-muted-foreground">{t(scope === "personal" ? "customScopePersonalHint" : "customScopeTeamHint")}</p>
            </Field>
          ) : !server && scope === "personal" ? (
            <p className="text-[13px] text-muted-foreground">{t("customPersonalDirectOnlyHint")}</p>
          ) : null}
          <Field id="mcp-url" label={t("mcpUrl")}>
            <Input
              id="mcp-url"
              type="url"
              inputMode="url"
              value={url}
              placeholder="https://example.com/mcp"
              autoComplete="off"
              spellCheck={false}
              required
              onChange={(event) => setUrl(event.target.value)}
            />
          </Field>
          <Field id="mcp-auth" label={t("mcpAuth")}>
            <Select value={auth} onValueChange={(value) => setAuth((value as AuthChoice | null) ?? "none")}>
              <SelectTrigger id="mcp-auth" className="w-full">
                <SelectValue>{(value) => t(authChoiceKey(value as AuthChoice))}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {(server ? (["keep", "none", "bearer", "headers", "oauth"] as const) : (["none", "bearer", "headers", "oauth"] as const)).map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {t(authChoiceKey(choice))}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {authRequired ? <p className="text-[13px] text-destructive">{t("mcpErrorAuthRequired")}</p> : null}
          {reauthorize ? <p className="text-[13px] text-muted-foreground">{t("mcpOAuthUrlChanged")}</p> : null}
          {auth === "bearer" ? (
            <Field id="mcp-token" label={t("mcpToken")}>
              <Input id="mcp-token" type="password" value={token} autoComplete="off" required onChange={(event) => setToken(event.target.value)} />
            </Field>
          ) : null}
          {auth === "headers" ? (
            <fieldset className="space-y-2">
              <legend className="sr-only">{t("mcpAuthHeaders")}</legend>
              {headers.map((header, index) => (
                <div key={index} className="flex items-center gap-2">
                  <Input
                    aria-label={t("mcpHeaderName")}
                    placeholder="X-API-Key"
                    value={header.name}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setHeaders((current) => current.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))}
                  />
                  <Input
                    aria-label={t("mcpHeaderValue")}
                    placeholder={t("mcpHeaderValue")}
                    type="password"
                    value={header.value}
                    autoComplete="off"
                    onChange={(event) => setHeaders((current) => current.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)))}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("mcpHeaderRemove")}
                    disabled={headers.length === 1}
                    onClick={() => setHeaders((current) => current.filter((_, i) => i !== index))}
                  >
                    <X aria-hidden />
                  </Button>
                </div>
              ))}
              {headers.length < 10 ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setHeaders((current) => [...current, { name: "", value: "" }])}>
                  <Plus aria-hidden />
                  {t("mcpHeaderAdd")}
                </Button>
              ) : null}
            </fieldset>
          ) : null}
          <ProbeResult probe={probe} />
          {failure ? <FormFailure title={t(failure.title)} reason={failure.reason} /> : null}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" className="sm:mr-auto" disabled={!canSubmit || !testable || probe.state === "testing"} onClick={() => void test()}>
            {t("mcpTest")}
          </Button>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t("cancel")}</Button>
          <Button type="submit" form="mcp-server-form" disabled={!canSubmit || saving}>
            {t("connectorSaveCredential")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ProbeState = { state: "testing" } | { state: "done"; result: McpTestResult };

/** Test once when the detail page opens, then retest when the key changes (URL or auth changes) or on run(). */
function useProbe(target: { id: string } | null, key: string): (ProbeState | { state: "idle" }) & { run: () => void } {
  const { organizationId } = useDemo();
  const [revision, setRevision] = React.useState(0);
  const [done, setDone] = React.useState<{ ticket: string; result: McpTestResult } | null>(null);
  const id = target?.id ?? null;
  const manualTicket = React.useRef<string | null>(null);
  // A result counts only for the test it was started for; until the current one answers, the state is testing.
  const ticket = organizationId && id ? JSON.stringify([organizationId, id, key, revision]) : null;
  React.useEffect(() => {
    if (!ticket || !organizationId || !id) return;
    let cancelled = false;
    const manual = ticket === manualTicket.current;
    manualTicket.current = null;
    void testMcpServerRequest(organizationId, { id, manual }).then((res) => {
      if (cancelled) return;
      setDone({
        ticket,
        result: res.status === 200 ? (res.body as unknown as McpTestResult) : { ok: false, error: typeof res.body?.error === "string" ? res.body.error : "request_failed" },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [ticket, organizationId, id]);
  const state: ProbeState | { state: "idle" } = !ticket ? { state: "idle" } : done?.ticket === ticket ? { state: "done", result: done.result } : { state: "testing" };
  return { ...state, run: () => {
    manualTicket.current = JSON.stringify([organizationId, id, key, revision + 1]);
    setRevision(revision + 1);
  } };
}

function ProbeResult({ probe }: { probe: ProbeState | { state: "idle" } }) {
  const { t } = useLocale();
  if (probe.state === "idle") return null;
  if (probe.state === "testing") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("mcpTesting")}
      </p>
    );
  }
  const result = probe.result;
  // An OAuth server that has not been authorized yet is a normal state, not a failed connection.
  if (!result.ok && result.error === "not_authorized") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("mcpProbeNotAuthorized")}
      </p>
    );
  }
  if (!result.ok) {
    return (
      <div role="alert" className="space-y-1 border border-destructive/25 bg-destructive/5 px-4 py-3 text-sm">
        <p className="font-medium text-destructive">
          {t("mcpTestFailed")} · {probeErrorText(result, t)}
        </p>
        {result.detail ? <p className="break-words text-[13px] text-muted-foreground">{result.detail}</p> : null}
      </div>
    );
  }
  return (
    <p role="status" className="text-sm font-medium text-success">
      {t("mcpTestOk", { count: result.tools.length })}
      {result.server?.name ? <span className="font-normal text-muted-foreground"> · {result.server.name}{result.server.version ? ` ${result.server.version}` : ""}</span> : null}
    </p>
  );
}

const PROBE_KEYS: Record<string, TranslationKey> = {
  unauthorized: "mcpProbeUnauthorized",
  not_authorized: "mcpProbeNotAuthorized",
  not_found: "mcpProbeNotFound",
  timeout: "mcpProbeTimeout",
  network: "mcpProbeNetwork",
  dns_failed: "mcpProbeDns",
  blocked_address: "mcpProbeBlocked",
  invalid_url: "mcpProbeInvalidUrl",
  protocol_error: "mcpProbeProtocol",
  response_too_large: "mcpProbeTooLarge",
  tool_error: "mcpProbeToolError",
};

function probeErrorText(result: Extract<McpTestResult, { ok: false }>, t: (key: TranslationKey, params?: Record<string, string | number>) => string): string {
  if (result.error === "http_error") return t("mcpProbeHttp", { status: result.status ?? "?" });
  const key = PROBE_KEYS[result.error];
  return key ? t(key) : t(errorCopyKey(result.error));
}

function authLabelKey(type: McpAuthType): TranslationKey {
  return type === "bearer" ? "mcpAuthBearer" : type === "headers" ? "mcpAuthHeaders" : type === "oauth" ? "mcpAuthOAuth" : "mcpAuthNone";
}

function authChoiceKey(choice: AuthChoice): TranslationKey {
  return choice === "keep" ? "mcpAuthKeep" : authLabelKey(choice);
}

function authText(server: McpServerView, t: (key: TranslationKey) => string): string {
  const label = t(authLabelKey(server.auth.type));
  if (server.auth.type === "oauth") {
    return `${label} · ${t(server.auth.authorized ? "mcpOAuthAuthorized" : "mcpOAuthNotAuthorized")}`;
  }
  return server.auth.type === "headers" && server.auth.headerNames.length > 0 ? `${label} · ${server.auth.headerNames.join(", ")}` : label;
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

function McpIcon({ className = "size-[38px]" }: { className?: string }) {
  return (
    <div aria-hidden className={`flex shrink-0 items-center justify-center bg-muted text-muted-foreground ${className}`}>
      <Server className="size-1/2" strokeWidth={1.6} />
    </div>
  );
}

/**
 * A server's own icon: try each URL in order (the declared icon, then favicons; lib/mcp-icon.ts), falling back to the generic MCP
 * icon. The images come from the server's domain, so no referrer is sent.
 */
function McpServerIcon({ icons, className = "size-[38px]" }: { icons: readonly string[]; className?: string }) {
  const list = icons.join("\n");
  const [failed, setFailed] = React.useState<{ list: string; count: number }>({ list, count: 0 });
  const index = failed.list === list ? failed.count : 0;
  const src = icons[index];
  if (!src) return <McpIcon className={className} />;
  return (
    <img
      key={src}
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      className={`shrink-0 object-contain [color-scheme:light] dark:rounded-md dark:bg-white dark:p-1 ${className}`}
      onError={() => setFailed({ list, count: index + 1 })}
    />
  );
}

function ListSkeleton() {
  return (
    <div aria-busy="true" className={GRID_CLASS}>
      {Array.from({ length: 3 }, (_, index) => (
        <div key={index} className="flex min-h-[92px] items-center gap-3.5 rounded-xl border border-border bg-card px-4 py-3.5">
          <Skeleton className="size-[38px] shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-3 w-36 max-w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div aria-busy="true" className="space-y-8">
      <div className="flex items-center gap-4">
        <Skeleton className="size-12" />
        <div className="space-y-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-3.5 w-64" />
        </div>
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function originOf(url: string): string {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return url.trim();
  }
}

function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return url;
  }
}
