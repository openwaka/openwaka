"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, ChevronRight, Plus, X } from "lucide-react";
import { toast } from "sonner";

import { localePrefix } from "@/i18n/routing";
import { CopyAdminLink, useTeamAdmin } from "@/components/ask-admin";
import { ConnectorAccessForm, SharedWithYou, teammateName } from "./connector-access";
import { ToolPolicyTable } from "./tool-policy-table";
import { ConnectorOAuthSettings } from "@/components/connector-oauth-settings";
import { PageLoadError } from "@/components/page-header";
import { PersonAvatar } from "@/components/person-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  authMarks,
  confirmOauthReturn,
  ConnectDialog,
  loadServiceAccounts,
  SectionCount,
  ServiceIcon,
  takeOauthReturn,
  type AccountRow,
  type ServiceAccountsBody,
} from "@/components/connector-shared";
import {
  connectorToolsUrl,
  disconnectConnectorAccount,
  renameConnectorAccount,
  saveConnectorAccountExternalAccess,
  saveConnectorCommentRequests,
} from "@/lib/api/real-client";
import { appEventExamples } from "@/lib/app-event-examples";
import { DEPARTMENT_NAME } from "@/lib/departments";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { docHref } from "@/lib/landing-path";
import { useDemo } from "@/lib/state";
import { visibleEmail } from "@/lib/utils";

export const PANEL = "divide-y divide-border overflow-hidden rounded-xl border border-border bg-card";

/** Load accounts for a service and reload when revision changes. */
function useServiceAccounts(service: string) {
  const { organizationId } = useDemo();
  const { locale } = useLocale();
  const [body, setBody] = React.useState<ServiceAccountsBody | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [revision, setRevision] = React.useState(0);
  React.useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    void loadServiceAccounts(organizationId, service).then((result) => {
      if (cancelled) return;
      setError(result.error);
      if (result.body) setBody(result.body);
    });
    return () => {
      cancelled = true;
    };
  }, [organizationId, service, revision, locale]);
  const reload = React.useCallback(() => setRevision((current) => current + 1), []);
  return { body, error, reload };
}

/** Confirm the full-page authorization attempt on return to this service page, then refresh the list. `onAdded` runs for a new account only. */
export function useOauthReturn(service: string, name: string | null, reload: () => void, onAdded?: () => void) {
  const { t } = useLocale();
  const { organizationId } = useDemo();
  React.useEffect(() => {
    if (!organizationId || !name) return;
    const pending = takeOauthReturn();
    if (!pending || pending.service !== service) return;
    void confirmOauthReturn(organizationId, pending, name, t).then((scope) => {
      // Only a new account carries a chosen name; a reconnect keeps its own.
      if (scope && pending.label) onAdded?.();
      reload();
    });
  }, [name, onAdded, organizationId, reload, service, t]);
}

export function Breadcrumb({ items }: { items: { href: string; label: string }[] }) {
  const { t } = useLocale();
  return (
    <nav aria-label={t("skillsBreadcrumb")} className="flex min-w-0 items-center gap-1 text-[13px] text-muted-foreground">
      {items.map((item, index) => (
        <React.Fragment key={item.href}>
          {index > 0 ? <ChevronRight aria-hidden className="size-3.5 shrink-0" /> : null}
          <Link href={item.href} className="truncate hover:text-foreground hover:underline">
            {item.label}
          </Link>
        </React.Fragment>
      ))}
    </nav>
  );
}

function unavailableService(modes: readonly string[]): boolean {
  return modes.includes("unavailable");
}

export function disconnectAccountConfirmKey(modes: readonly string[]) {
  return unavailableService(modes) ? "connectorDisconnectAccountConfirmUnavailable" : "connectorDisconnectAccountConfirm";
}

/** An old chat account may still have access on the other side, where Waka cannot remove it. */
export function DisconnectConfirmHint({ modes }: { modes: readonly string[] }) {
  const { t, locale } = useLocale();
  return (
    <>
      {t(disconnectAccountConfirmKey(modes))}
      {unavailableService(modes) ? <>{" "}
        <a href={localePrefix(locale) + docHref("old-chat-connections")} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-foreground underline underline-offset-2">
          {t("connectorDisconnectExternalHelp")}<ArrowUpRight aria-hidden className="size-3.5" />
        </a>
      </> : null}
    </>
  );
}

export function StatusBadge({ status }: { status: AccountRow["status"] }) {
  const { t } = useLocale();
  if (status === "active") return <Badge variant="success">{t("connectorAccountActive")}</Badge>;
  // A neutral in-progress badge, not Sign-in expired: that label invited a second sign-in, which failed the one in progress.
  if (status === "reconnecting") return <Badge variant="secondary">{t("connectorStatusReconnecting")}</Badge>;
  return <Badge variant="warning">{t("connectorStatusExpired")}</Badge>;
}

function formatDay(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : locale === "pt-BR" ? "pt-BR" : locale === "de" ? "de-DE" : "en", {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
  }).format(date);
}

export function PageSkeleton() {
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

type DialogState = { mode: "add" } | { mode: "reconnect"; account: AccountRow } | null;

/** List visible accounts by scope at /connector/[service], newest first within each scope. */
export function ConnectorServiceView({ service }: { service: string }) {
  const { organizationId } = useDemo();
  const { t } = useLocale();
  const { body, error, reload } = useServiceAccounts(service);
  const needsAdmin = body?.service.modes.includes("setup_required") && body.service.oauthSetup?.configurable && !body.canManage;
  const admin = useTeamAdmin(needsAdmin ? organizationId : null);
  const [dialog, setDialog] = React.useState<DialogState>(null);
  const [tab, setTab] = React.useState("accounts");
  const [pendingConnect, setPendingConnect] = React.useState(false);
  // "?add" opens the dialog once, then leaves the address. With an account already there, sharing or reconnecting it may be enough.
  const router = useRouter();
  const add = useSearchParams().has("add");
  const [addRequested, setAddRequested] = React.useState(add);
  if (addRequested && body) {
    setAddRequested(false);
    if (body.accounts.length === 0 && authMarks(body.service).length > 0) setDialog({ mode: "add" });
  }
  React.useEffect(() => {
    if (add) router.replace(`/connector/${encodeURIComponent(service)}`, { scroll: false });
  }, [add, router, service]);
  /** Null until an account is added on this visit, false once dismissed. */
  const [watchOffer, setWatchOffer] = React.useState<boolean | null>(null);
  const offerWatch = React.useCallback(() => setWatchOffer((current) => current ?? true), []);
  React.useEffect(() => {
    if (pendingConnect && body?.service.modes.includes("oauth")) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Consume the pending click when the asynchronous service data arrives.
      setPendingConnect(false);
      setDialog({ mode: "add" });
    }
  }, [pendingConnect, body]);
  useOauthReturn(service, body?.service.displayName ?? null, reload, offerWatch);

  if (!body) {
    return (
      <div className="mx-auto w-full max-w-[896px] space-y-6">
        <Breadcrumb items={[{ href: "/connector", label: t("connectorTitle") }]} />
        {error ? <PageLoadError message={`${t("connectorLoadError")} ${t(errorCopyKey(error))}`} onRetry={reload} /> : <PageSkeleton />}
      </div>
    );
  }

  const card = body.service;
  const marks = authMarks(card);
  const connectable = marks.length > 0;

  return (
    <div className="mx-auto w-full max-w-[896px] space-y-8">
      <Breadcrumb items={[{ href: "/connector", label: t("connectorTitle") }]} />
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-4">
          <ServiceIcon name={card.displayName} url={card.iconUrl} className="size-12" />
          <div className="min-w-0 space-y-1.5">
            <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.01em] text-foreground">{card.displayName}</h1>
            {card.description ? <p className="max-w-2xl text-sm text-muted-foreground">{card.description}</p> : null}
            {marks.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {marks.map((mark) => (
                  <span key={mark} className="border border-border px-1.5 text-[11px] leading-[18px] text-muted-foreground">
                    {t(mark)}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        {connectable && tab === "accounts" ? (
          <Button type="button" className="shrink-0" onClick={() => setDialog({ mode: "add" })}>
            <Plus />
            {t("connectorAddAccount")}
          </Button>
        ) : null}
      </div>

      {error ? <PageLoadError message={`${t("connectorLoadError")} ${t(errorCopyKey(error))}`} onRetry={reload} /> : null}
      {card.oauthSetup?.unavailable ? <PageLoadError message={t("connectorOAuthReadError")} onRetry={reload} /> : null}
      <Tabs value={tab} onValueChange={setTab}>
        {body.canManage && body.oauthSettings ? <TabsList aria-label={card.displayName} className="mb-6">
          <TabsTrigger value="accounts">{t("connectorAccountsTab")}</TabsTrigger>
          <TabsTrigger value="settings">{t("connectorConnectionSettings")}</TabsTrigger>
        </TabsList> : null}
        <TabsContent value="accounts" className="space-y-6">
          {card.modes.includes("setup_required") && card.oauthSetup?.configurable ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border border-border p-4">
              <p className="text-sm">{body.canManage ? t("connectorOAuthNeedsSetup") : t("connectorOAuthContactAdmin", { admin })}</p>
              {body.canManage ? <Button variant="outline" onClick={() => setTab("settings")}>{t("connectorConfigureOAuth")}</Button> : organizationId ? <CopyAdminLink orgId={organizationId} path={`/connector/${encodeURIComponent(service)}`} /> : null}
            </div>
          ) : null}
          {watchOffer && body.appEventsAvailable ? <WatchSuggestions service={service} name={card.displayName} onDismiss={() => setWatchOffer(false)} /> : null}
          <AccountSections
            service={service}
            accounts={body.accounts}
            externalPermissionsEnabled={body.externalPermissionsEnabled}
            connectable={connectable}
            modes={card.modes}
            onReconnect={(account) => setDialog({ mode: "reconnect", account })}
          />
        </TabsContent>
        {body.canManage && body.oauthSettings ? <TabsContent value="settings">
          <ConnectorOAuthSettings organizationId={organizationId} key={service} service={service} settings={body.oauthSettings} onRefresh={reload} onSaved={(connect) => {
            if (connect) { setTab("accounts"); setPendingConnect(true); }
            reload();
          }} />
        </TabsContent> : null}
      </Tabs>

      <ConnectDialog
        organizationId={organizationId}
        key={dialog ? (dialog.mode === "add" ? "add" : `reconnect:${dialog.account.id}`) : "closed"}
        card={dialog ? card : null}
        target={dialog?.mode === "reconnect" ? { connectionId: dialog.account.id, label: dialog.account.label, scope: dialog.account.scope, adminApproval: dialog.account.adminApproval } : null}
        takenNames={body.accounts.map((account) => account.label)}
        canManage={dialog?.mode === "reconnect" ? dialog.account.canManage : true}
        onClose={() => { setDialog(null); reload(); }}
        onDone={() => {
          if (dialog?.mode === "add") offerWatch();
          setDialog(null);
          reload();
        }}
      />
    </div>
  );
}

/** What Waka can watch for in a service, offered once after an account is added. Each row opens the request in web chat to edit and send. */
export function WatchSuggestions({ service, name, onDismiss }: { service: string; name: string; onDismiss: () => void }) {
  const { t, locale } = useLocale();
  const examples = appEventExamples(service, locale);
  if (!examples.length) return null;
  return (
    <section aria-labelledby="connector-watch" className={PANEL}>
      <div className="flex items-center justify-between gap-3 py-2.5 pr-3 pl-5 max-sm:pr-2 max-sm:pl-4">
        <h2 id="connector-watch" className="text-sm font-medium text-foreground">{t("connectorWatchTitle", { name })}</h2>
        <Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={t("connectorDismiss")} onClick={onDismiss}>
          <X />
        </Button>
      </div>
      {examples.map((example) => (
        <Link
          key={example}
          href={"/chat?prompt=" + encodeURIComponent(example)}
          className="flex items-center gap-3.5 px-5 py-3 text-sm text-foreground outline-none hover:bg-accent/50 focus-visible:underline max-sm:gap-2 max-sm:px-4"
        >
          <span className="min-w-0 flex-1">{example}</span>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </Link>
      ))}
    </section>
  );
}

export function AccountSections({
  service,
  accounts,
  externalPermissionsEnabled,
  connectable,
  modes = [],
  onReconnect,
}: {
  service: string;
  accounts: AccountRow[];
  externalPermissionsEnabled?: boolean;
  connectable: boolean;
  modes?: readonly string[];
  onReconnect: (account: AccountRow) => void;
}) {
  const { t, locale } = useLocale();
  const unavailable = unavailableService(modes);
  if (accounts.length === 0) {
    return (
      <section aria-labelledby="connector-accounts" className="space-y-3">
        <h2 id="connector-accounts" className="text-sm text-muted-foreground">
          {t("connectorAccountCount", { count: 0 })}
        </h2>
        <div className="rounded-xl border border-dashed border-border px-5 py-8">
          <p className="text-sm text-muted-foreground">{t("connectorAccountsEmpty")}</p>
        </div>
      </section>
    );
  }

  const withAccess = (...scopes: AccountRow["accessScope"][]) => accounts.filter((account) => scopes.includes(account.accessScope));
  const sections = [
    { id: "connector-team", title: t("connectorSectionTeam"), rows: withAccess("team") },
    { id: "connector-shared", title: t("connectorSectionShared"), rows: withAccess("shared", "department") },
    { id: "connector-private", title: t("connectorSectionPrivate"), rows: withAccess("personal") },
  ];
  return sections.map(({ id, title, rows }) => (
    <AccountGroup key={id} id={id} title={title} count={rows.length}>
      {rows.map((account) => (
        <AccountItem key={account.id} href={`/connector/${encodeURIComponent(service)}/${encodeURIComponent(account.id)}`} label={account.label} status={account.status}
          // Restarting a reconnect would fail the sign-in in progress.
          onReconnect={account.status === "expired" && account.canManage && connectable ? () => onReconnect(account) : undefined}
          statusNote={account.status === "expired" && unavailable ? t("connectorExpiredCannotReconnect") : undefined}>
          <AccountPerson account={account} />
          {externalPermissionsEnabled && account.scope === "team" && account.allowExternalChannels ? (
            <Badge variant="outline">{t("externalChannelBadge")}</Badge>
          ) : null}
          <span>{formatDay(account.addedAt, locale)}</span>
        </AccountItem>
      ))}
    </AccountGroup>
  ));
}

/** The accounts with one kind of access. Nothing without accounts. */
export function AccountGroup({ id, title, count, children }: { id: string; title: string; count: number; children: React.ReactNode }) {
  if (!count) return null;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex items-center gap-2">
        <h2 id={id} className="text-base font-semibold text-foreground">{title}</h2>
        <SectionCount count={count} />
      </div>
      <ul className={PANEL}>{children}</ul>
    </section>
  );
}

/** One account that opens its own page. The children are the grey line under its name. */
export function AccountItem({ href, label, status, onReconnect, statusNote, children }: {
  href: string;
  label: string;
  status: AccountRow["status"];
  onReconnect?: () => void;
  statusNote?: string;
  children: React.ReactNode;
}) {
  const { t } = useLocale();
  return (
    <li className="relative flex flex-wrap items-center gap-3.5 px-5 py-4 hover:bg-accent/50 max-sm:gap-2 max-sm:px-4">
      <div className="min-w-0 flex-1 space-y-2">
        <Link href={href} className="block truncate text-sm font-medium text-foreground outline-none after:absolute after:inset-0 focus-visible:underline">
          {label}
        </Link>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted-foreground">{children}</div>
      </div>
      {status === "active" ? (
        <span role="img" aria-label={t("connectorAccountActive")} className="size-2 shrink-0 rounded-full bg-success-dot" />
      ) : (
        <div className="flex flex-wrap items-center gap-3.5 max-lg:order-last max-lg:w-full max-lg:gap-2">
          <StatusBadge status={status} />
          {onReconnect ? (
            <Button type="button" variant="outline" size="sm" className="relative z-10 shrink-0" onClick={onReconnect}>
              {t("connectorReconnectAction")}
            </Button>
          ) : statusNote ? (
            <span className="text-[13px] text-muted-foreground">{statusNote}</span>
          ) : null}
        </div>
      )}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </li>
  );
}

/** Who shares a shared account, or how many teammates have it; who added any other account. */
function AccountPerson({ account }: { account: AccountRow }) {
  const { t } = useLocale();
  if (account.department && account.isOwner) return <span>{t("connectorSharedWithDepartment", { department: t(DEPARTMENT_NAME[account.department]) })}</span>;
  if (account.accessScope === "shared" && account.isOwner) {
    const count = account.sharedWith.length;
    return <span>{t(count === 1 ? "connectorSharedWithOne" : "connectorSharedWith", { count })}</span>;
  }
  const person = account.sharedBy ? { id: account.sharedBy.userId, name: teammateName(account.sharedBy) }
    : account.addedBy ? { id: account.addedBy.id, name: account.addedBy.name || visibleEmail(account.addedBy.email) } : null;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {person ? <PersonAvatar id={person.id} label={person.name} className="size-5 shrink-0 text-[10px]" /> : null}
      <span className="truncate">{person ? t(account.sharedBy ? "connectorSharedBy" : "connectorAddedBy", { name: person.name }) : t("connectorAddedByUnknown")}</span>
    </span>
  );
}

/**
 * Show account access at /connector/[service]/[accountId]. Account managers can rename, reconnect or disconnect it.
 * Everyone else who can use it sees its access and tools, without settings.
 */
export function ConnectorAccountView({ service, accountId }: { service: string; accountId: string }) {
  const { t, locale } = useLocale();
  const { organizationId, canManageOrg } = useDemo();
  const router = useRouter();
  const { body, error, reload } = useServiceAccounts(service);
  const params = useSearchParams();
  const selectedTab = params.get("tab");
  const [labelDraft, setLabelDraft] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [disconnecting, setDisconnecting] = React.useState(false);
  const [reconnecting, setReconnecting] = React.useState(false);
  const [savingExternal, setSavingExternal] = React.useState(false);
  const [savingComments, setSavingComments] = React.useState(false);
  useOauthReturn(service, body?.service.displayName ?? null, reload);

  const crumbs = [
    { href: "/connector", label: t("connectorTitle") },
    { href: `/connector/${encodeURIComponent(service)}`, label: body?.service.displayName ?? service },
  ];
  if (!body) {
    return (
      <div className="mx-auto w-full max-w-[896px] space-y-6">
        <Breadcrumb items={crumbs} />
        {error ? <PageLoadError message={`${t("connectorLoadError")} ${t(errorCopyKey(error))}`} onRetry={reload} /> : <PageSkeleton />}
      </div>
    );
  }
  const account = body.accounts.find((row) => row.id === accountId) ?? null;
  if (!account) {
    return (
      <div className="mx-auto w-full max-w-[896px] space-y-6">
        <Breadcrumb items={crumbs} />
        <p className="text-sm text-muted-foreground">{t("connectorAccountNotFound")}</p>
      </div>
    );
  }

  const card = body.service;
  const canManage = account.canManage;
  const connectable = authMarks(card).length > 0;
  const unavailable = unavailableService(card.modes);
  const sharedBy = account.sharedBy;
  const tab = selectedTab === "tools" || (selectedTab === "settings" && canManage) ? selectedTab : "access";
  const toggleExternalAccess = async (allowExternalChannels: boolean) => {
    if (!organizationId || !body.canManage || account.scope !== "team" || savingExternal) return;
    setSavingExternal(true);
    const res = await saveConnectorAccountExternalAccess(organizationId, service, account.id, allowExternalChannels);
    setSavingExternal(false);
    if (res.status !== 200) {
      toast.error(t("connectorErrorSave"), { description: t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status })) });
      reload();
      return;
    }
    toast.success(t("connectorToastSaved"));
    reload();
  };
  const toggleComments = async (enabled: boolean) => {
    if (!organizationId || savingComments) return;
    setSavingComments(true);
    const res = await saveConnectorCommentRequests(organizationId, service, account.id, enabled);
    setSavingComments(false);
    if (res.status === 200) toast.success(t("connectorToastSaved"));
    else toast.error(t("connectorErrorSave"), { description: t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status })) });
    reload();
  };
  const labelValue = labelDraft ?? account.label;
  const labelChanged = labelValue.trim() !== account.label && labelValue.trim().length > 0;

  const saveLabel = async () => {
    if (!organizationId || !canManage || !labelChanged) return;
    setSaving(true);
    const res = await renameConnectorAccount(organizationId, service, account.id, labelValue.trim());
    setSaving(false);
    if (res.status !== 200) {
      toast.error(t("connectorErrorSave"), {
        description: t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status })),
      });
      return;
    }
    toast.success(t("connectorToastSaved"));
    setLabelDraft(null);
    reload();
  };

  const disconnect = async () => {
    if (!organizationId || !canManage) return;
    setDisconnecting(true);
    const res = await disconnectConnectorAccount(organizationId, service, account.id);
    setDisconnecting(false);
    if (res.status !== 200) {
      toast.error(t("connectorErrorDisconnect", { name: account.label }), {
        description: t(errorCopyKey(typeof res.body?.error === "string" ? res.body.error : { status: res.status })),
      });
      return;
    }
    toast.success(t("connectorToastDisconnected", { name: account.label }));
    router.push(`/connector/${encodeURIComponent(service)}`);
  };

  const row = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-1.5 px-5 py-3.5 sm:flex-row sm:items-center sm:gap-6">
      <dt className="text-sm text-muted-foreground sm:w-40 sm:shrink-0">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm text-foreground">{value}</dd>
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-[896px] space-y-8">
      <Breadcrumb items={crumbs} />
      <div className="flex min-w-0 items-center gap-4">
        <ServiceIcon name={card.displayName} url={card.iconUrl} className="size-12" />
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-[26px] leading-tight font-semibold tracking-[-0.01em] text-foreground">{account.label}</h1>
            <StatusBadge status={account.status} />
            {body.externalPermissionsEnabled && account.scope === "team" && account.allowExternalChannels ? (
              <Badge variant="outline">{t("externalChannelBadge")}</Badge>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">{card.displayName}</p>
          {account.status === "expired" && unavailable ? (
            <p className="text-sm text-muted-foreground">{t("connectorExpiredCannotReconnect")}</p>
          ) : null}
        </div>
      </div>

      <Tabs value={tab} onValueChange={(value) => {
        const next = new URLSearchParams(params);
        next.set("tab", value);
        router.replace("?" + next.toString(), { scroll: false });
      }} className="gap-6">
        <TabsList>
          <TabsTrigger value="access">{t("connectorTabAccess")}</TabsTrigger>
          <TabsTrigger value="tools">{t("connectorTabTools")}</TabsTrigger>
          {canManage ? <TabsTrigger value="settings">{t("connectorTabSettings")}</TabsTrigger> : null}
        </TabsList>

        <TabsContent value="access" className="space-y-6">
          {sharedBy ? (
            <SharedWithYou organizationId={organizationId} service={service} account={account} owner={sharedBy}
              onLeft={() => router.push(`/connector/${encodeURIComponent(service)}`)} />
          ) : (
            // Start again from the saved access whenever it changes.
            <ConnectorAccessForm key={[account.id, account.accessScope, account.department, body.department, ...account.sharedWith.map((person) => person.memberId)].join()}
              organizationId={organizationId} service={service} account={account} department={body.department} admin={canManageOrg} onSaved={reload} />
          )}
          {body.externalPermissionsEnabled && account.scope === "team" ? (
            <div className={PANEL}>
              <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <label htmlFor="connector-allow-external" className="block text-sm font-medium text-foreground">
                    {t("connectorExternalChannelsLabel")}
                  </label>
                  <p className="text-[13px] text-muted-foreground">{t("connectorExternalChannelsHint")}</p>
                </div>
                <Switch
                  id="connector-allow-external"
                  checked={Boolean(account.allowExternalChannels)}
                  // An admin setting, also when the member who connected the account manages the rest.
                  disabled={!body.canManage || savingExternal}
                  onCheckedChange={(checked) => void toggleExternalAccess(checked)}
                />
              </div>
            </div>
          ) : null}
          <dl className={PANEL}>
            {row(
              t("connectorAccessAddedBy"),
              account.addedBy ? (
                <span className="flex min-w-0 items-center gap-2.5">
                  <PersonAvatar
                    id={account.addedBy.id}
                    label={account.addedBy.name || visibleEmail(account.addedBy.email)}
                    className="size-7 text-xs"
                  />
                  <span className="min-w-0 truncate font-medium">{account.addedBy.name || visibleEmail(account.addedBy.email)}</span>
                </span>
              ) : (
                <span className="text-muted-foreground">{t("connectorAddedByUnknown")}</span>
              ),
            )}
            {row(t("connectorAccessAddedAt"), formatDay(account.addedAt, locale))}
            {row(t("connectorAccessStatus"), <StatusBadge status={account.status} />)}
          </dl>
        </TabsContent>

        <TabsContent value="tools">
          {organizationId && <ToolPolicyTable key={organizationId + account.id} url={connectorToolsUrl(organizationId, service, account.id)} help={t("connectorToolHelp")}
            readOnly={sharedBy ? t(account.department ? "connectorSharedWithYourDepartment" : "connectorToolReadOnlyShared", { name: teammateName(sharedBy) }) : t("connectorToolReadOnly")} />}
        </TabsContent>
        {canManage ? <TabsContent value="settings">
          <div className={PANEL}>
            <SettingRow label={t("connectorAccountName")} labelFor="connector-account-name" hint={t("connectorAccountNameHint")}>
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveLabel();
                }}
              >
                <Input
                  id="connector-account-name"
                  value={labelValue}
                  maxLength={40}
                  autoComplete="off"
                  disabled={saving}
                  onChange={(event) => setLabelDraft(event.target.value)}
                />
                <Button type="submit" variant="outline" disabled={saving || !labelChanged}>
                  {t("connectorSaveCredential")}
                </Button>
              </form>
            </SettingRow>
            {typeof account.commentRequests === "boolean" ? (
              <SettingRow label={t("connectorCommentsLabel")} labelFor="connector-comments" hint={t("connectorCommentsHint")}>
                <Switch
                  id="connector-comments"
                  checked={account.commentRequests}
                  disabled={savingComments || (account.status !== "active" && !account.commentRequests)}
                  onCheckedChange={(checked) => void toggleComments(checked)}
                />
              </SettingRow>
            ) : null}
            {connectable ? (
              <SettingRow label={t("connectorReconnectAction")} hint={t("connectorReconnectHint")}>
                <Button type="button" variant="outline" onClick={() => setReconnecting(true)}>
                  {t("connectorReconnectAction")}
                </Button>
              </SettingRow>
            ) : null}
            <SettingRow label={t("connectorDisconnectBtn")} hint={confirming ? <DisconnectConfirmHint modes={card.modes} /> : t("connectorDisconnectAccountHint")}>
              {confirming ? (
                <div role="status" className="flex gap-2">
                  <Button type="button" variant="outline" disabled={disconnecting} onClick={() => setConfirming(false)}>
                    {t("cancel")}
                  </Button>
                  <Button type="button" variant="destructive" disabled={disconnecting} autoFocus onClick={() => void disconnect()}>
                    {t("connectorDisconnectConfirmBtn")}
                  </Button>
                </div>
              ) : (
                <Button type="button" variant="destructive" onClick={() => setConfirming(true)}>
                  {t("connectorDisconnectBtn")}
                </Button>
              )}
            </SettingRow>
          </div>
        </TabsContent> : null}
      </Tabs>

      <ConnectDialog
        organizationId={organizationId}
        key={reconnecting ? `reconnect:${account.id}` : "closed"}
        card={reconnecting ? card : null}
        target={{ connectionId: account.id, label: account.label, scope: account.scope, adminApproval: account.adminApproval }}
        canManage={canManage}
        onClose={() => { setReconnecting(false); reload(); }}
        onDone={() => {
          setReconnecting(false);
          reload();
        }}
      />
    </div>
  );
}

/** Settings row with a label and muted description on the left and a 300px control on the right. Stack on narrow screens. */
function SettingRow({
  label,
  labelFor,
  hint,
  children,
}: {
  label: string;
  labelFor?: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2.5 px-5 py-3 sm:min-h-16 sm:flex-row sm:items-center sm:gap-6">
      <div className="min-w-0 flex-1 space-y-[3px]">
        {labelFor ? (
          <label htmlFor={labelFor} className="block text-sm font-medium text-foreground">
            {label}
          </label>
        ) : (
          <span className="block text-sm font-medium text-foreground">{label}</span>
        )}
        {hint ? <p className="text-[13px] text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="w-full min-w-0 sm:w-[300px] sm:shrink-0">{children}</div>
    </div>
  );
}
