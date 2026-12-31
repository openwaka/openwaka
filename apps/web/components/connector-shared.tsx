"use client";

import * as React from "react";
import { toast } from "sonner";

import { useWorkbenchOrg } from "@/components/workbench-state";
import { authClient } from "@/lib/auth/client";
import { suggestAccountName, ACCOUNT_NAME_MAX } from "@waka/protocol/connector-account-name";
import { errorCopyKey } from "@/lib/error-copy";
import { AdminApprovalLink } from "@/components/admin-approval-link";
import { WakaMark } from "@/components/waka-mark";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  fetchConnectorAccounts,
  renameConnectorAccount,
  saveConnectorApiKey,
  saveConnectorCustom,
  startConnectorOAuth,
} from "@/lib/api/real-client";
import type { Department } from "@/lib/departments";
import type { AdminApproval } from "@/lib/microsoft-approval";
import { OAUTH_RETURN_KEY, receiveOauthPopupMessage } from "@/lib/connector-oauth-popup";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { accountContentNotice } from "@/lib/mailbox-services";
import { PLAID_SERVICE } from "@/lib/plaid/service";
import { visibleEmail } from "@/lib/utils";

type CatalogMode = "oauth" | "api_key" | "custom" | "setup_required" | "unavailable";
export type ConnectionScope = "personal" | "team";
type ConnectMethod = "oauth" | "api_key" | "custom";

type CatalogField = {
  key: string;
  label: string | null;
  required: boolean;
  secret: boolean;
  description?: string | null;
};

/** What a service asks for when it is connected with an API key or other entered values. */
export type CredentialForm = {
  apiKeyLabel: string | null;
  apiKeyDescription?: string | null;
  apiKeyFields: CatalogField[];
  customFields: CatalogField[];
};

export type CatalogCard = CredentialForm & {
  service: string;
  displayName: string;
  iconUrl: string | null;
  description?: string | null;
  authTypes: string[];
  modes: CatalogMode[];
  categories?: { id: string; displayName: string }[];
  /** Reconnecting is counted apart so a card with only a sign-in in progress does not say Sign-in expired. */
  accounts: { active: number; reconnecting: number; expired: number };
  oauthSetup?: { configurable: boolean; unavailable: boolean };
  adminApproval?: AdminApproval | null;
};

export type AccountTeammate = { memberId: string; userId: string; name: string; email: string };

export type AccountRow = {
  id: string;
  /** Who owns it: a shared account is still its owner's personal account. */
  scope: ConnectionScope;
  /** Who can use it. */
  accessScope: ConnectionScope | "shared" | "department";
  isOwner: boolean;
  /** The department that may read with it, for accessScope "department". */
  department: Department | null;
  /** Filled in for the owner only. */
  sharedWith: AccountTeammate[];
  /** The owner, on an account a teammate shares with the current member. */
  sharedBy: AccountTeammate | null;
  canShareToTeam: boolean;
  allowExternalChannels?: boolean;
  canManage: boolean;
  label: string;
  /** reconnecting: a sign-in to reconnect it was started and is not finished. */
  status: "active" | "reconnecting" | "expired";
  /** Like the card's, for the app a reconnect of this account signs in with. */
  adminApproval?: AdminApproval | null;
  /** Whether the owner can ask Waka in comments on their Google files. Null where it is not offered. */
  commentRequests?: boolean | null;
  addedBy: { id: string; name: string; email: string; image: string | null } | null;
  addedAt: string;
};

export type ServiceAccountsBody = {
  canManage: boolean;
  externalPermissionsEnabled?: boolean;
  appEventsAvailable?: boolean;
  service: CatalogCard;
  /** The current member's own, or null. */
  department: Department | null;
  accounts: AccountRow[];
  oauthSettings?: import("@/lib/api/catalog-connection").OAuthApplicationSettings | null;
};

function isServiceAccountsBody(value: unknown): value is ServiceAccountsBody {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return Array.isArray(row.accounts) && Boolean(row.service) && typeof row.canManage === "boolean";
}

export async function loadServiceAccounts(orgId: string, service: string): Promise<{ body: ServiceAccountsBody | null; error: string | null }> {
  const res = await fetchConnectorAccounts(orgId, service);
  if (res.status === 200 && isServiceAccountsBody(res.body)) return { body: res.body, error: null };
  return { body: null, error: typeof res.body?.error === "string" ? res.body.error : "request_failed" };
}

async function findActiveAccount(orgId: string, service: string, connectionId: string): Promise<AccountRow | null> {
  const { body } = await loadServiceAccounts(orgId, service);
  return body?.accounts.find((account) => account.id === connectionId && account.status === "active") ?? null;
}

/**
 * Rename a just-connected OAuth account to the name chosen before sign-in. The connection already works under its default
 * name, so a failure (including a name taken in the meantime) is dropped and the default stays.
 */
async function applyChosenName(orgId: string, service: string, connectionId: string, label: string) {
  try {
    await renameConnectorAccount(orgId, service, connectionId, label);
  } catch {
    // Keep the default name.
  }
}

/** Record the service and account row ID to confirm after full-page authorization. For a new account, also keep the chosen name. */
export type OauthReturn = { service: string; connectionId: string; label?: string };

function writeOauthReturn(value: OauthReturn) {
  try {
    window.sessionStorage.setItem(OAUTH_RETURN_KEY, JSON.stringify(value));
  } catch {
    // If storage is unavailable, the callback simply omits the notification.
  }
}

/** Read and clear the full-page authorization record. Treat malformed records as missing. */
export function takeOauthReturn(): OauthReturn | null {
  try {
    const raw = window.sessionStorage.getItem(OAUTH_RETURN_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(OAUTH_RETURN_KEY);
    const parsed = JSON.parse(raw) as Partial<OauthReturn>;
    if (typeof parsed.service !== "string" || typeof parsed.connectionId !== "string") return null;
    return { service: parsed.service, connectionId: parsed.connectionId, ...(typeof parsed.label === "string" && parsed.label ? { label: parsed.label } : {}) };
  } catch {
    return null;
  }
}

/** Report success only if this full-page authorization attempt connected. Otherwise report it as incomplete. */
export async function confirmOauthReturn(
  orgId: string,
  pending: OauthReturn,
  name: string,
  t: (key: TranslationKey, values?: Record<string, string | number>) => string,
) {
  const { body } = await loadServiceAccounts(orgId, pending.service);
  const account = body?.accounts.find((row) => row.id === pending.connectionId && row.status === "active");
  if (account && pending.label && pending.label !== account.label) await applyChosenName(orgId, pending.service, account.id, pending.label);
  if (account) toast.success(t("connectorToastConnected", { name }));
  else toast.error(t("connectorErrorConnect", { name }), { description: t("connectorOauthIncomplete") });
  return account?.scope;
}

/** Authentication badges on cards and page headers show which connection methods the service supports. */
export function authMarks(card: Pick<CatalogCard, "modes">): TranslationKey[] {
  const marks: TranslationKey[] = [];
  if (card.modes.includes("oauth")) marks.push("connectorAuthOAuth");
  if (card.modes.includes("api_key")) marks.push("connectorAuthApiKey");
  if (card.modes.includes("custom")) marks.push("connectorAuthCustom");
  return marks;
}

export function SectionCount({ count }: { count: number }) {
  return <span className="text-sm text-muted-foreground tabular-nums">{count}</span>;
}

/** Why a form did not go through, above its buttons. */
export function FormFailure({ title, reason }: { title: string; reason: React.ReactNode }) {
  return <p role="alert" className="text-2sm text-destructive"><span className="block font-medium">{title}</span>{reason}</p>;
}

export function ServiceIcon({ name, url, className = "size-[38px]" }: { name: string; url: string | null; className?: string }) {
  const [failed, setFailed] = React.useState(false);
  const letter = Array.from(name)[0]?.toUpperCase() ?? "?";
  if (!url || failed) {
    return (
      <div aria-hidden className={`flex shrink-0 items-center justify-center bg-muted text-[15px] font-semibold text-muted-foreground ${className}`}>
        {letter}
      </div>
    );
  }
  return (
    <img
      src={url}
      alt=""
      className={`shrink-0 object-contain [color-scheme:light] dark:rounded-md dark:bg-white dark:p-1 ${className}`}
      onError={() => setFailed(true)}
      onLoad={(event) => {
        const image = event.currentTarget;
        if (image.naturalWidth < 1 || image.naturalHeight < 1) setFailed(true);
      }}
    />
  );
}

/** The same scope choices appear in the workbench and in signed chat onboarding. */
function ConnectorScopePicker({ value, onChange, scopes, organizationName }: {
  value: ConnectionScope;
  onChange: (scope: ConnectionScope) => void;
  scopes: ConnectionScope[];
  organizationName?: string;
}) {
  const { t } = useLocale();
  return <fieldset className="space-y-3 text-left">
    <legend className="sr-only">{t("connectorScopeLabel")}</legend>
    {scopes.map((scope) => (
      <label key={scope} className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 has-checked:border-primary">
        <input type="radio" name="connector-scope" value={scope} checked={value === scope} onChange={() => onChange(scope)} className="mt-1 accent-primary" />
        <span className="space-y-1">
          <span className="block text-sm font-medium">{t(scope === "personal" ? "scopePrivate" : "scopeTeam")}{scope === "team" && organizationName ? ` · ${organizationName}` : ""}</span>
          <span className="block text-[13px] text-muted-foreground">{t(scope === "personal" ? "connectorScopePersonalHint" : "connectorScopeTeamHint")}</span>
        </span>
      </label>
    ))}
  </fieldset>;
}

export function ConnectionError({ code, detail }: { code: unknown; detail?: unknown }) {
  const { t } = useLocale();
  const message = t(errorCopyKey(code));
  if (code !== "credential_rejected" || typeof detail !== "string" || !detail) return message;
  return <>{message}<span className="mt-1 block wrap-anywhere">{detail}</span></>;
}

/** Add an account or reconnect the supplied target; narrow screens use a bottom sheet. */
export function ConnectDialog({
  organizationId,
  organizationName,
  card,
  target,
  takenNames,
  canManage,
  onClose,
  onDone,
  saveCredential,
  onAuthorize,
  onConfigureOAuth,
}: {
  organizationId: string | null;
  organizationName?: string;
  card: CatalogCard | null;
  /** Names of the accounts this service already shows, so the proposed name for a new one is free. */
  takenNames?: readonly string[];
  target?: { connectionId: string; label: string; scope: ConnectionScope; adminApproval?: AdminApproval | null } | null;
  canManage: boolean;
  onClose: () => void;
  onDone: (connectionId: string, scope: ConnectionScope) => void;
  onAuthorize?: () => void;
  onConfigureOAuth?: () => void;
  saveCredential?: (input: { method: "api_key"; apiKey: string; fields: Record<string, string> } | { method: "custom"; fields: Record<string, string> }) => ReturnType<typeof saveConnectorApiKey>;
}) {
  const { t } = useLocale();
  const user = authClient.useSession().data?.user;
  const [scope, setScope] = React.useState<ConnectionScope | null>(target?.scope ?? null);
  const [draftScope, setDraftScope] = React.useState<ConnectionScope>("personal");
  /** What the person typed in the name field; null while it still follows the suggestion for the chosen scope. */
  const [typedName, setTypedName] = React.useState<string | null>(null);
  /** The name the server refused as already in use; shown under the field until the name changes. */
  const [takenName, setTakenName] = React.useState<string | null>(null);
  const narrow = useNarrow();
  const methods = card ? connectableModes(card) : [];
  // The parent uses a key to reset this state when the card changes.
  const [method, setMethod] = React.useState<ConnectMethod>(() => methods[0] ?? "oauth");
  const [apiKey, setApiKey] = React.useState("");
  const [extra, setExtra] = React.useState<Record<string, string>>({});
  const [values, setValues] = React.useState<Record<string, string>>({});
  /** A required field is empty. */
  const [missingRequired, setMissingRequired] = React.useState(false);
  const [oauthPhase, setOauthPhase] = React.useState<"form" | "progress">("form");
  const [busy, setBusy] = React.useState(false);
  /** Why the last try did not connect it. */
  const [failure, setFailure] = React.useState<{ code: unknown; detail?: unknown } | null>(null);
  /** The last sign-in window closed without connecting. Microsoft may have asked for an administrator there. */
  const [incomplete, setIncomplete] = React.useState(false);
  /** Remember which row holds this OAuth attempt so the popup callback can confirm the same attempt. */
  const attemptRef = React.useRef<string | null>(target?.connectionId ?? null);
  const stopOauth = React.useRef<(() => void) | null>(null);
  const popupRef = React.useRef<Window | null>(null);

  React.useEffect(
    () => () => {
      stopOauth.current?.();
      popupRef.current?.close();
    },
    [],
  );

  if (!card) return null;
  const suggestedName = suggestAccountName({
    scope: draftScope,
    userName: user?.name,
    email: visibleEmail(user?.email),
    service: card.displayName,
    taken: takenNames,
  });
  const accountName = (typedName ?? suggestedName).trim();
  const adminApproval = target ? target.adminApproval : card.adminApproval;
  /** Only a new account is named here; a reconnect keeps its name. */
  const newName = target ? {} : { label: accountName };
  const connecting = oauthPhase === "progress";
  const title = target ? `${t("connectorReconnectAction")} · ${target.label}` : t("connectorDialogConnect", { name: card.displayName });
  const description = !scope ? t("connectorScopePrompt") : connecting ? t("connectorOauthProgress", { name: card.displayName }) : t(scope === "personal" ? "connectorPersonalNotice" : "connectorShareNotice");

  const failed = (code: unknown, detail?: unknown) => setFailure({ code, detail });
  /** A name already in use goes back to the first step, under the name field; any other failure shows above the buttons. */
  const rejected = (code: unknown, detail?: unknown) => {
    if (code === "label_taken" && !target) {
      setTakenName(accountName);
      setScope(null);
      return;
    }
    failed(code, detail);
  };
  const continueWithName = () => {
    setScope(draftScope);
  };
  const connected = (connectionId: string) => {
    toast.success(t("connectorToastConnected", { name: card.displayName }));
    onDone(connectionId, scope ?? "personal");
  };

  const completeOauth = async (popup: Window | null) => {
    const stop = stopOauth.current;
    if (!stop) return;
    stop();
    popup?.close();
    popupRef.current = null;
    if (!organizationId) {
      setOauthPhase("form");
      failed("oauth_incomplete");
      return;
    }
    const attempt = attemptRef.current;
    const active = attempt ? await findActiveAccount(organizationId, card.service, attempt) : null;
    if (attempt && active) {
      if (!target && active.label !== accountName) await applyChosenName(organizationId, card.service, attempt, accountName);
      connected(attempt);
      return;
    }
    setOauthPhase("form");
    setIncomplete(true);
    failed("oauth_incomplete");
  };

  const connect = () => {
    if (!organizationId || !canManage || !scope) return;
    const popup = window.open("about:blank", "waka-connector-oauth", "popup,width=500,height=700");
    popupRef.current = popup;
    if (!popup) {
      void connectFullPage();
      return;
    }
    setOauthPhase("progress");
    setFailure(null);
    setMissingRequired(false);
    let settled = false;
    const stop = () => {
      settled = true;
      window.clearInterval(watch);
      window.removeEventListener("message", onMessage);
      if (stopOauth.current === stop) stopOauth.current = null;
    };
    const onMessage = (event: MessageEvent) => {
      if (settled || !receiveOauthPopupMessage(event, popup, window.location.origin)) return;
      void completeOauth(popup);
    };
    const watch = window.setInterval(() => {
      if (!settled && popup.closed) void completeOauth(popup);
    }, 400);
    stopOauth.current = stop;
    window.addEventListener("message", onMessage);
    void (async () => {
      setBusy(true);
      try {
        const res = await startConnectorOAuth(organizationId, card.service, { scope, ...(target ? { connectionId: target.connectionId } : newName) });
        setBusy(false);
        if (typeof res.body?.connectionId === "string") attemptRef.current = res.body.connectionId;
        if (settled) return;
        if (popup.closed) {
          await completeOauth(popup);
          return;
        }
        if (res.status !== 200 || typeof res.body.authorizationUrl !== "string") {
          stop();
          popup.close();
          setOauthPhase("form");
          rejected(typeof res.body?.error === "string" ? res.body.error : { status: res.status });
          return;
        }
        let url: URL;
        try {
          url = new URL(res.body.authorizationUrl);
        } catch {
          stop();
          popup.close();
          setOauthPhase("form");
          failed("invalid_response");
          return;
        }
        if (url.protocol !== "https:") {
          stop();
          popup.close();
          setOauthPhase("form");
          failed("invalid_response");
          return;
        }
        popup.location.href = url.toString();
      } catch {
        setBusy(false);
        if (settled) return;
        stop();
        popup.close();
        setOauthPhase("form");
        failed("request_failed");
      }
    })();
  };

  const connectFullPage = async () => {
    if (!organizationId || !canManage || !scope) return;
    setBusy(true);
    setFailure(null);
    setMissingRequired(false);
    const res = await startConnectorOAuth(organizationId, card.service, { scope, ...(target ? { connectionId: target.connectionId } : newName) });
    setBusy(false);
    if (res.status !== 200 || typeof res.body.authorizationUrl !== "string" || typeof res.body.connectionId !== "string") {
      rejected(typeof res.body?.error === "string" ? res.body.error : { status: res.status });
      return;
    }
    let url: URL;
    try {
      url = new URL(res.body.authorizationUrl);
    } catch {
      failed("invalid_response");
      return;
    }
    if (url.protocol !== "https:") {
      failed("invalid_response");
      return;
    }
    writeOauthReturn({ service: card.service, connectionId: res.body.connectionId, ...(target ? {} : { label: accountName }) });
    window.location.assign(url.toString());
  };

  const saveKey = async () => {
    if (!organizationId || !canManage || !scope || !apiKey.trim()) return;
    const missing = card.apiKeyFields.some((field) => field.required && !(extra[field.key] ?? "").trim());
    if (missing) {
      setMissingRequired(true);
      return;
    }
    setBusy(true);
    setFailure(null);
    setMissingRequired(false);
    const res = saveCredential ? await saveCredential({ method: "api_key", apiKey: apiKey.trim(), fields: extra }) : await saveConnectorApiKey(organizationId, card.service, {
      apiKey: apiKey.trim(),
      extra,
      scope,
      ...(target ? { connectionId: target.connectionId } : newName),
    });
    // What they typed stays until it is saved.
    setBusy(false);
    if (res.status !== 200) {
      rejected(typeof res.body?.error === "string" ? res.body.error : { status: res.status }, res.body.detail);
      return;
    }
    connected(typeof res.body?.connectionId === "string" ? res.body.connectionId : "");
  };

  const saveCustom = async () => {
    if (!organizationId || !canManage || !scope) return;
    const missing = card.customFields.some((field) => field.required && !(values[field.key] ?? "").trim());
    if (missing) {
      setMissingRequired(true);
      return;
    }
    setBusy(true);
    setFailure(null);
    setMissingRequired(false);
    const res = saveCredential ? await saveCredential({ method: "custom", fields: values }) : await saveConnectorCustom(organizationId, card.service, values, { scope, ...(target ? { connectionId: target.connectionId } : newName) });
    setBusy(false);
    if (res.status !== 200) {
      rejected(typeof res.body?.error === "string" ? res.body.error : { status: res.status }, res.body.detail);
      return;
    }
    connected(typeof res.body?.connectionId === "string" ? res.body.connectionId : "");
  };

  const formBody = (
    <div className="space-y-4">
      {methods.length > 1 ? (
        <Tabs value={method} onValueChange={(value) => setMethod(methods.find((item) => item === value) ?? method)}>
          <TabsList aria-label={t("connectorDialogMethod")}>
            {methods.map((item) => (
              <TabsTrigger key={item} value={item}>
                {t(item === "oauth" ? "connectorModeOAuth" : item === "api_key" ? "connectorModeApiKey" : "connectorModeCustom")}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : null}
      {!canManage ? <p className="text-[13px] text-muted-foreground">{t("connectorMemberHint")}</p> : null}
      {card.service === PLAID_SERVICE ? <p className="text-sm text-muted-foreground">{t("connectBankNotice")}</p> : null}
      {method === "api_key" && methods.includes("api_key") ? (
        <form
          id="connector-credential-form"
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void saveKey();
          }}
        >
          <CredentialInputs form={card} method="api_key" autoFocus apiKey={apiKey} onApiKey={setApiKey} values={extra}
            onValue={(key, value) => setExtra((current) => ({ ...current, [key]: value }))} />
        </form>
      ) : null}
      {method === "custom" && methods.includes("custom") ? (
        <form
          id="connector-credential-form"
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void saveCustom();
          }}
        >
          <CredentialInputs form={card} method="custom" autoFocus values={values}
            onValue={(key, value) => setValues((current) => ({ ...current, [key]: value }))} />
        </form>
      ) : null}
      {incomplete && method === "oauth" && adminApproval ? (
        <AdminApprovalLink approval={adminApproval} surface="console" organizationId={organizationId} />
      ) : null}
      {onConfigureOAuth ? <Button type="button" variant="link" onClick={onConfigureOAuth}>{t("connectorConnectionSettings")}</Button> : null}
      {missingRequired ? <p role="alert" className="text-2sm text-destructive">{t("connectorErrorRequired")}</p> : null}
      {failure ? <FormFailure title={t("connectorErrorConnect", { name: card.displayName })} reason={<ConnectionError {...failure} />} /> : null}
    </div>
  );

  const body = !scope ? (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor="connector-new-account-name" className="block text-sm font-medium text-foreground">
          {t("connectorDialogAccountName")}
        </label>
        <Input
          id="connector-new-account-name"
          autoComplete="off"
          required
          autoFocus
          maxLength={ACCOUNT_NAME_MAX}
          aria-invalid={takenName !== null}
          aria-describedby={takenName !== null ? "connector-new-account-name-error" : undefined}
          value={typedName ?? suggestedName}
          onChange={(event) => {
            setTypedName(event.target.value);
            setTakenName(null);
          }}
        />
        {takenName !== null ? (
          <p id="connector-new-account-name-error" role="alert" className="text-[13px] text-destructive">
            {t("connectorErrorLabelTaken", { name: takenName })}
          </p>
        ) : null}
      </div>
      <ConnectorScopePicker value={draftScope} onChange={(next) => { setDraftScope(next); setTakenName(null); }}
        scopes={["personal", "team"]} organizationName={organizationName} />
      {draftScope === "team" ? <p role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">{t(accountContentNotice(card.service))}</p> : null}
    </div>
  ) : connecting ? (
    <div className="flex items-center justify-center gap-3 py-2">
      <WakaMark className="h-10 w-10 shrink-0" />
      <span aria-hidden className="text-muted-foreground">
        ···
      </span>
      <ServiceIcon name={card.displayName} url={card.iconUrl} className="size-10" />
    </div>
  ) : (
    formBody
  );

  const footer = !scope ? (
    // Keyed apart from the submit button below: reusing one element would turn this click into a form submit once the
    // credential form already holds a key (after a refused name sent the person back here).
    <Button key="continue" type="button" disabled={busy || accountName.length === 0} onClick={continueWithName}>{t("connectorScopeContinue")}</Button>
  ) : connecting ? (
    <Button type="button" variant="outline" onClick={() => void completeOauth(popupRef.current)}>
      {t("connectorDismiss")}
    </Button>
  ) : method === "oauth" ? (
    <Button type="button" disabled={!canManage || busy} autoFocus onClick={onAuthorize ?? connect}>
      {t("connectorAuthorizeAction", { name: card.displayName })}
    </Button>
  ) : (
    <Button key="save" type="submit" form="connector-credential-form" disabled={!canManage || busy || (method === "api_key" && apiKey.trim().length === 0)}>
      {t("connectorSaveCredential")}
    </Button>
  );

  return (
    <DialogShell
      narrow={narrow}
      title={title}
      description={description}
      icon={<ServiceIcon name={card.displayName} url={card.iconUrl} className="size-11" />}
      body={body}
      footer={connecting ? footer : <><Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t("cancel")}</Button>{footer}</>}
      onClose={() => {
        if (connecting) {
          void completeOauth(popupRef.current);
          return;
        }
        onClose();
      }}
    />
  );
}

export function DialogShell({
  narrow,
  title,
  description,
  icon,
  body,
  footer,
  onClose,
}: {
  narrow: boolean;
  title: string;
  description: React.ReactNode;
  icon: React.ReactNode;
  body: React.ReactNode;
  footer: React.ReactNode;
  onClose: () => void;
}) {
  const heading = (
    <div className="flex items-center gap-3.5">
      {icon}
      <div className="min-w-0 space-y-1">
        {narrow ? <SheetTitle>{title}</SheetTitle> : <DialogTitle>{title}</DialogTitle>}
        {narrow ? <SheetDescription>{description}</SheetDescription> : <DialogDescription>{description}</DialogDescription>}
      </div>
    </div>
  );
  if (narrow) {
    return (
      <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
        <SheetContent side="bottom" className="max-h-[85vh] gap-2 overflow-y-auto rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]">
          <SheetHeader>{heading}</SheetHeader>
          <div className="px-4">{body}</div>
          {footer ? <div className="flex flex-col-reverse gap-2 px-4 pt-2 pb-4">{footer}</div> : null}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[min(85vh,40rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>{heading}</DialogHeader>
        {body}
        {footer ? <DialogFooter>{footer}</DialogFooter> : null}
      </DialogContent>
    </Dialog>
  );
}

/** The fields of one way to connect a service with entered values. */
export function CredentialInputs({ form, method, autoFocus, apiKey = "", onApiKey, values, onValue }: {
  form: CredentialForm;
  method: "api_key" | "custom";
  autoFocus?: boolean;
  apiKey?: string;
  onApiKey?: (value: string) => void;
  values: Record<string, string>;
  onValue: (key: string, value: string) => void;
}) {
  const { t } = useLocale();
  const key = method === "api_key";
  return (
    <>
      {key ? (
        <SecretField id="credential-api-key" label={form.apiKeyLabel ?? t("connectorApiKeyLabel")} help={form.apiKeyDescription}
          secret required autoFocus={autoFocus} value={apiKey} onChange={(value) => onApiKey?.(value)} />
      ) : null}
      {(key ? form.apiKeyFields : form.customFields).map((field, index) => (
        <SecretField
          key={field.key}
          id={`credential-${field.key}`}
          label={field.label ?? field.key}
          help={field.description}
          secret={field.secret}
          required={field.required}
          autoFocus={autoFocus && !key && index === 0}
          value={values[field.key] ?? ""}
          onChange={(value) => onValue(field.key, value)}
        />
      ))}
    </>
  );
}

export function SecretField({
  id,
  label,
  help,
  placeholder,
  multiline,
  secret,
  required,
  value,
  autoFocus,
  onChange,
}: {
  id: string;
  label: string;
  help?: string | null;
  placeholder?: string;
  multiline?: boolean;
  secret: boolean;
  required: boolean;
  value: string;
  autoFocus?: boolean;
  onChange: (value: string) => void;
}) {
  const helpId = help ? `${id}-help` : undefined;
  const control = {
    id, placeholder, required, autoFocus, value, autoComplete: "off", "aria-describedby": helpId,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  };
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      {help ? (
        <p id={helpId} className="text-[13px] text-muted-foreground">
          {help}
        </p>
      ) : null}
      {multiline && !secret ? <Textarea {...control} /> : <Input {...control} type={secret ? "password" : "text"} />}
    </div>
  );
}

export function useNarrow() {
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const apply = () => setNarrow(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);
  return narrow;
}

function connectableModes(service: CatalogCard): ConnectMethod[] {
  const modes: ConnectMethod[] = [];
  if (service.modes.includes("oauth")) modes.push("oauth");
  if (service.modes.includes("api_key")) modes.push("api_key");
  if (service.modes.includes("custom")) modes.push("custom");
  return modes;
}

/** Links already in messages and bookmarks still point to the same routes in a preview team. */
export function useConnectorBreadcrumbs(custom = false) {
  const { t } = useLocale();
  const { pluginPreview } = useWorkbenchOrg();
  const items = [{ href: "/connector", label: t(pluginPreview ? "pluginDirectory" : "connectorTitle") }];
  if (custom) items.push({ href: "/connector?tab=mcp", label: t(pluginPreview ? "pluginDirectoryCustom" : "customTab") });
  return items;
}
