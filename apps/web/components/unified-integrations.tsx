"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";

import { CopyAdminLink, useTeamAdmin } from "@/components/ask-admin";
import {
  AccountGroup, AccountItem, Breadcrumb, ConnectorAccountView, ConnectorServiceView, PageSkeleton, PANEL, StatusBadge, useOauthReturn,
} from "@/components/connector-accounts";
import { ServiceIcon } from "@/components/connector-shared";
import { PageLoadError } from "@/components/page-header";
import { ServiceConnectDialog } from "@/components/service-connect-dialog";
import { SettingRow, SettingsSection } from "@/components/settings-panel";
import { ToolPolicyTable } from "@/components/tool-policy-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { aisaPrice } from "@/lib/aisa-price";
import { disconnectServiceAccount, fetchIntegrations, serviceToolsUrl } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { platformOf, type IntegrationPlatform, type ServiceSource } from "@/lib/integration-platforms";
import { useDemo } from "@/lib/state";
import {
  AISA_ICON, aisaReady, isIntegrations, isServiceAccount, platformAccounts, platformDescription, serviceStatus, type Integrations, type ServiceAccount,
} from "@/lib/unified-catalog";

/**
 * The integration pages of a team with unified integrations: one page per platform, whichever provider holds its
 * accounts, one per social or ad account, and the built-in AIsa. Everything else keeps the pages of the app catalog.
 */

const kindLabel: Record<ServiceSource, TranslationKey> = { social: "integrationKindSocial", ads: "integrationKindAds" };
const EXAMPLES = ["integrationAisaExampleSearch", "integrationAisaExampleFinance", "integrationAisaExampleSocial", "integrationAisaExampleImage"] as const;

function useIntegrations(orgId: string | null) {
  const [body, setBody] = React.useState<Integrations | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [revision, setRevision] = React.useState(0);
  React.useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void fetchIntegrations(orgId).then((res) => {
      if (cancelled) return;
      const loaded = res.status === 200 && isIntegrations(res.body);
      setError(loaded ? null : typeof res.body?.error === "string" ? res.body.error : "request_failed");
      if (loaded) setBody(res.body as Integrations);
    });
    return () => {
      cancelled = true;
    };
  }, [orgId, revision]);
  const reload = React.useCallback(() => setRevision((current) => current + 1), []);
  return { body, error, reload };
}

/** The page at /connector/[service]. */
export function IntegrationView({ service }: { service: string }) {
  const { unifiedIntegrations } = useWorkbenchOrg();
  if (unifiedIntegrations && (service === "aisa" || platformOf(service))) return <UnifiedView service={service} />;
  return <ConnectorServiceView service={service} />;
}

function Page({ crumbs = [], children }: { crumbs?: { href: string; label: string }[]; children: React.ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="mx-auto w-full max-w-[896px] space-y-8">
      <Breadcrumb items={[{ href: "/connector", label: t("connectorTitle") }, ...crumbs]} />
      {children}
    </div>
  );
}

function LoadError({ code, onRetry }: { code: string; onRetry: () => void }) {
  const { t } = useLocale();
  return <PageLoadError message={`${t("connectorLoadError")} ${t(errorCopyKey(code))}`} onRetry={onRetry} />;
}

function UnifiedView({ service }: { service: string }) {
  const { organizationId } = useDemo();
  const { body, error, reload } = useIntegrations(organizationId);
  if (!organizationId || !body) return <Page>{error ? <LoadError code={error} onRetry={reload} /> : <PageSkeleton />}</Page>;
  // A deployment without AIsa connects these platforms through the app catalog.
  if (!aisaReady(body)) return <ConnectorServiceView service={service} />;
  const platform = platformOf(service);
  return platform
    ? <PlatformView orgId={organizationId} service={service} platform={platform} body={body} error={error} reload={reload} />
    : <AisaView body={body} />;
}

function PlatformView({ orgId, service, platform, body, error, reload }: {
  orgId: string;
  service: string;
  platform: IntegrationPlatform;
  body: Integrations;
  error: string | null;
  reload: () => void;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const add = useSearchParams().has("add");
  const accounts = platformAccounts(body, platform);
  const [connecting, setConnecting] = React.useState(add && body.canManage && !accounts.length);
  const admin = useTeamAdmin(body.canManage ? null : orgId);
  // An app account that signs in again on the full page comes back here.
  useOauthReturn(service, platform.name, reload);
  React.useEffect(() => {
    if (add) router.replace(`/connector/${encodeURIComponent(service)}`, { scroll: false });
  }, [add, router, service]);

  const withAccess = (scope: "team" | "shared" | "personal") => accounts.filter((account) => (isServiceAccount(account) ? "team" : account.accessScope) === scope);
  const groups = [
    { id: "connector-team", title: t("connectorSectionTeam"), rows: withAccess("team") },
    { id: "connector-shared", title: t("connectorSectionShared"), rows: withAccess("shared") },
    { id: "connector-private", title: t("connectorSectionPrivate"), rows: withAccess("personal") },
  ];
  const missing = body.unavailable.some((source) => platform[source]);
  return (
    <Page>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <ServiceIcon name={platform.name} url={platform.icon} className="size-12" />
          <div className="min-w-0 space-y-1.5">
            <h1 className="text-2.5xl leading-tight font-semibold tracking-[-0.01em] text-foreground">{platform.name}</h1>
            <p className="max-w-2xl text-sm text-muted-foreground">{t(platformDescription(platform))}</p>
          </div>
        </div>
        {body.canManage ? (
          <Button type="button" className="shrink-0" onClick={() => setConnecting(true)}>
            <Plus />
            {t("connectorAddAccount")}
          </Button>
        ) : null}
      </div>
      {error || missing ? <LoadError code={error ?? "connector_failed"} onRetry={reload} /> : null}
      {body.canManage ? null : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
          <p className="text-sm">{t("integrationAskAdmin", { admin })}</p>
          <CopyAdminLink orgId={orgId} path={`/connector/${platform.id}`} />
        </div>
      )}
      <div className="space-y-6">
        {accounts.length || missing ? null : (
          <p className="rounded-xl border border-dashed border-border px-5 py-8 text-sm text-muted-foreground">{t("connectorAccountsEmpty")}</p>
        )}
        {groups.map(({ id, title, rows }) => (
          <AccountGroup key={id} id={id} title={title} count={rows.length}>
            {rows.map((account) => (
              <AccountItem key={account.source + account.targetId} label={account.label}
                href={`/connector/${encodeURIComponent(isServiceAccount(account) ? account.source : account.service)}/${encodeURIComponent(account.targetId)}`}
                status={isServiceAccount(account) ? serviceStatus(account) : account.status}>
                <span>{t(isServiceAccount(account) ? kindLabel[account.source] : "integrationKindApp")}</span>
                {!isServiceAccount(account) && account.sharedBy ? <span>{t("connectorSharedBy", { name: account.sharedBy })}</span> : null}
              </AccountItem>
            ))}
          </AccountGroup>
        ))}
      </div>
      {connecting ? (
        <ServiceConnectDialog orgId={orgId} platform={platform}
          onClose={() => { setConnecting(false); reload(); }} onConnected={() => { setConnecting(false); reload(); }} />
      ) : null}
    </Page>
  );
}

function AisaView({ body }: { body: Integrations }) {
  const { t, locale } = useLocale();
  return (
    <Page>
      <div className="flex min-w-0 items-start gap-4">
        <ServiceIcon name="AIsa" url={AISA_ICON} className="size-12" />
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2.5xl leading-tight font-semibold tracking-[-0.01em] text-foreground">AIsa</h1>
            <Badge variant="info">{t("integrationBuiltIn")}</Badge>
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">{t("integrationAisaDesc")}</p>
        </div>
      </div>
      <div className={PANEL}>
        <SettingRow control="button" label={t("integrationAisaLimit")} hint={t("integrationAisaLimitHint")}>
          <span className="text-sm font-medium text-foreground tabular-nums">{aisaPrice(body.aisaTurnLimitMicros, locale, body.aisaPricing)}</span>
        </SettingRow>
      </div>
      <SettingsSection title={t("integrationAisaExamples")}>
        <div className={PANEL}>
          {EXAMPLES.map((example) => (
            <Link key={example} href={"/chat?prompt=" + encodeURIComponent(t(example))}
              className="flex items-center gap-3 px-5 py-3 text-sm text-foreground outline-none hover:bg-accent/50 focus-visible:underline max-sm:px-4">
              <span className="min-w-0 flex-1">{t(example)}</span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          ))}
        </div>
      </SettingsSection>
    </Page>
  );
}

/** The page of one social or ad account, at /connector/social/[id] and /connector/ads/[id]. */
export function ServiceAccountPage({ source, targetId }: { source: ServiceSource; targetId: string }) {
  const { unifiedIntegrations } = useWorkbenchOrg();
  return unifiedIntegrations ? <LoadedAccount source={source} targetId={targetId} /> : <ConnectorAccountView service={source} accountId={targetId} />;
}

function LoadedAccount({ source, targetId }: { source: ServiceSource; targetId: string }) {
  const { t } = useLocale();
  const { organizationId } = useDemo();
  const { body, error, reload } = useIntegrations(organizationId);
  if (!organizationId || !body) return <Page>{error ? <LoadError code={error} onRetry={reload} /> : <PageSkeleton />}</Page>;
  const account = body.accounts.filter(isServiceAccount).find((item) => item.source === source && item.targetId === targetId);
  const platform = account && platformOf(account.platform, source);
  if (account && platform) return <ServiceAccountView orgId={organizationId} account={account} platform={platform} canManage={body.canManage} reload={reload} />;
  return (
    <Page>
      {error || body.unavailable.includes(source) ? <LoadError code={error ?? "connector_failed"} onRetry={reload} />
        : <p className="text-sm text-muted-foreground">{t("connectorAccountNotFound")}</p>}
    </Page>
  );
}

function ServiceAccountView({ orgId, account, platform, canManage, reload }: {
  orgId: string;
  account: ServiceAccount;
  platform: IntegrationPlatform;
  canManage: boolean;
  reload: () => void;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const params = useSearchParams();
  const [reconnecting, setReconnecting] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [disconnecting, setDisconnecting] = React.useState(false);
  const { source, targetId, label } = account;
  const page = `/connector/${platform.id}`;
  const selected = params.get("tab");
  const tab = selected === "tools" || (selected === "settings" && canManage) ? selected : "access";
  const status = <StatusBadge status={serviceStatus(account)} />;

  const disconnect = async () => {
    setDisconnecting(true);
    const res = await disconnectServiceAccount(orgId, source, targetId);
    setDisconnecting(false);
    if (res.status !== 200) {
      toast.error(t("connectorErrorDisconnect", { name: label }), { description: t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status })) });
      return;
    }
    toast.success(t("connectorToastDisconnected", { name: label }));
    router.push(page);
  };

  return (
    <Page crumbs={[{ href: page, label: platform.name }]}>
      <div className="flex min-w-0 items-center gap-4">
        <ServiceIcon name={platform.name} url={platform.icon} className="size-12" />
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="truncate text-2.5xl leading-tight font-semibold tracking-[-0.01em] text-foreground">{label}</h1>
            {status}
          </div>
          <p className="text-sm text-muted-foreground">{platform.name} · {t(kindLabel[source])}</p>
        </div>
      </div>
      <Tabs value={tab} onValueChange={(value) => router.replace(`?tab=${value}`, { scroll: false })} className="gap-6">
        <TabsList>
          <TabsTrigger value="access">{t("connectorTabAccess")}</TabsTrigger>
          <TabsTrigger value="tools">{t("connectorTabTools")}</TabsTrigger>
          {canManage ? <TabsTrigger value="settings">{t("connectorTabSettings")}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="access">
          <div className={PANEL}>
            <SettingRow control="button" label={t("connectorAccessWho")} hint={t("connectorScopeTeamHint")}>
              <span className="text-sm text-foreground">{t("connectorAccessTeam")}</span>
            </SettingRow>
            <SettingRow control="button" label={t("connectorAccessStatus")}>{status}</SettingRow>
          </div>
        </TabsContent>
        <TabsContent value="tools">
          <ToolPolicyTable url={serviceToolsUrl(orgId, source, targetId)} help={t("integrationToolHelp")} readOnly={t("apiToolReadOnly")} />
        </TabsContent>
        {canManage ? (
          <TabsContent value="settings">
            <div className={PANEL}>
              <SettingRow control="button" label={t("connectorReconnectAction")} hint={t("connectorReconnectHint")}>
                <Button type="button" variant="outline" onClick={() => setReconnecting(true)}>{t("connectorReconnectAction")}</Button>
              </SettingRow>
              <SettingRow control="button" label={t("connectorDisconnectBtn")} hint={t(confirming ? "connectorDisconnectAccountConfirm" : "connectorDisconnectAccountHint")}>
                {confirming ? (
                  <div role="status" className="flex gap-2">
                    <Button type="button" variant="outline" disabled={disconnecting} onClick={() => setConfirming(false)}>{t("cancel")}</Button>
                    <Button type="button" variant="destructive" disabled={disconnecting} autoFocus onClick={() => void disconnect()}>{t("connectorDisconnectConfirmBtn")}</Button>
                  </div>
                ) : (
                  <Button type="button" variant="destructive" onClick={() => setConfirming(true)}>{t("connectorDisconnectBtn")}</Button>
                )}
              </SettingRow>
            </div>
          </TabsContent>
        ) : null}
      </Tabs>
      {reconnecting ? (
        <ServiceConnectDialog orgId={orgId} platform={platform} reconnect={account}
          onClose={() => { setReconnecting(false); reload(); }} onConnected={() => { setReconnecting(false); reload(); }} />
      ) : null}
    </Page>
  );
}
