"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, CircleAlert, Clock, Link2, Link2Off, LoaderCircle, ShieldCheck } from "lucide-react";

import { AdminApprovalLink } from "@/components/admin-approval-link";
import { AuthShell, authButtonClass } from "@/components/auth-shell";
import { ChannelLogo, type BrandChannelId } from "@/components/brand-icons";
import { ConnectionError, CredentialInputs, ServiceIcon, type CredentialForm } from "@/components/connector-shared";
import { WakaMark } from "@/components/waka-mark";
import { cn } from "cn";
import { toast } from "sonner";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { sendJson } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { loginHref } from "@/lib/auth/post-auth-destination";
import { errorCopyKey } from "@/lib/error-copy";
import { ACCOUNT_NAME_MAX, suggestAccountName } from "@waka/protocol/connector-account-name";
import type { ConnectKind } from "@/lib/connect-link";
import type { ChatConnectMode } from "@/lib/connector-connect-mode";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { accountContentNotice } from "@/lib/mailbox-services";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { AdminApproval } from "@/lib/microsoft-approval";
import { slackResultNotice } from "@/lib/slack-connection-view";

export type ConnectRequest = {
  token: string;
  kind: ConnectKind;
  scope: "personal" | "team";
  /** The person picks here who the new account is for; `scope` is selected first. */
  chooseScope?: boolean;
  /** Asked for in a Slack channel, where everyone sees what Waka reads with the account. */
  inRoom?: boolean;
  /** The account holds bank data, so the page says what Waka reads and where it goes. */
  bank?: boolean;
  memberName: string;
  orgName: string;
  service: string;
  serviceName: string;
  iconUrl: string | null;
  account: string | null;
  /** The account still works but was not given a permission Waka needs. */
  missingAccess?: boolean;
  usable: { id: string; label: string; scope: "personal" | "team" }[];
  takenNames: string[];
  /** The name the person typed before they had to sign in. */
  givenName?: string | null;
  /** A name the person just chose that another account already has. */
  takenName?: string | null;
  mode: ChatConnectMode;
  /** The values to enter here, for a service that has no sign-in page of its own. */
  credentials?: (CredentialForm & { methods: ("api_key" | "custom")[] }) | null;
  /** Adding a team account takes a Waka sign-in this browser does not have. */
  teamNeedsSignIn?: boolean;
  adminApproval?: AdminApproval | null;
  adminRequired: boolean;
  /** Only the person the link is for can use it, and they are no admin, so signing in does not help. */
  notForAdmin?: boolean;
  signInRequired?: boolean;
  signedInAsOther?: boolean;
};

/** Side padding of the panel's sections. On a phone the panel runs edge to edge. */
const SECTION = "px-8 max-sm:px-5";

/** One white panel split by 1px rules; the layout's only frame. */
function Panel({ children }: { children: React.ReactNode }) {
  return <section className="overflow-hidden rounded-xl border border-border bg-card max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0">{children}</section>;
}

/** A muted band closing the panel, for the line that applies to the whole page. */
function PanelFooter({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={cn(SECTION, "flex gap-2.5 border-t border-border bg-sidebar py-3.5 text-[13px] leading-relaxed text-muted-foreground")}>
      {icon}
      <span>{children}</span>
    </div>
  );
}

/**
 * The service and Waka at either end of one row. A dashed line with a link mark while the link is still to be made; a
 * solid accent line with a check once it is. The service's own logo leads so the person can tell at a glance which
 * account they are about to hand over.
 */
function Pairing({ serviceName, iconUrl, channelIcon, linked = false }: {
  serviceName: string;
  iconUrl: string | null;
  channelIcon?: BrandChannelId | null;
  linked?: boolean;
}) {
  return (
    <div className="flex items-center" aria-hidden>
      <span className="flex size-[52px] shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-white">
        {channelIcon ? <ChannelLogo id={channelIcon} className="size-7" /> : <ServiceIcon name={serviceName} url={iconUrl} className="size-7 text-[17px]" />}
      </span>
      {linked ? (
        <span className="flex flex-1 items-center">
          <span className="h-0.5 flex-1 bg-primary" />
          <span className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3.5" strokeWidth={3} />
          </span>
          <span className="h-0.5 flex-1 bg-primary" />
        </span>
      ) : (
        <span className="relative mx-3 flex flex-1 items-center justify-center">
          <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-input-hover" />
          <span className="relative flex size-7 items-center justify-center rounded-md border border-input bg-card text-muted-foreground">
            <Link2 className="size-3.5" strokeWidth={2} />
          </span>
        </span>
      )}
      <WakaMark className="size-[52px] shrink-0" />
    </div>
  );
}

function Steps({ items }: { items: string[] }) {
  const { t } = useLocale();
  return (
    <section>
      <h2 className="text-[12px] font-semibold tracking-[0.04em] text-muted-foreground">{t("connectStepsTitle")}</h2>
      <ol className="mt-4 space-y-3.5">
        {items.map((item, index) => (
          <li key={item} className="flex items-start gap-3.5">
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center text-[12px] font-semibold tabular-nums",
                index === 0 ? "bg-primary text-primary-foreground" : "border border-input text-muted-foreground",
              )}
            >
              {index + 1}
            </span>
            <span className={cn("pt-0.5 text-[15px] leading-snug", index === 0 ? "font-medium text-foreground" : "text-muted-foreground")}>{item}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** A warning note for the cases where the page cannot go on as asked. */
export function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-warning-dot/45 bg-warning-bg px-3.5 py-3 text-[14px] leading-relaxed text-warning">{children}</p>;
}

const SCOPE_LABEL = { personal: "connectorAccessMe", team: "connectorAccessTeam" } as const;

// The buttons work before React does, so this runs with the HTML and marks the page once a sign-in is on its way. It
// outlives this page when the person signs in to Waka first, so it must ignore the login form.
const START_ONCE = `document.addEventListener("submit",function(e){if(e.target.getAttribute("action")!=="/api/connect/start")return;var d=document.documentElement.dataset;if(d.connectStarted)e.preventDefault();else d.connectStarted="1"},true)`;

/** Only the HTML's copy runs. React warns about one it renders itself, unless its type is not a script. */
export function StartOnceScript() {
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: START_ONCE }}
    />
  );
}

/**
 * One submission per visit. The link works once and the sign-in page can take seconds to open, so a second click would
 * replace that page with "Link expired". `starting` is the pressed button: an existing account's ID, a service, or "sign-in".
 */
export function useStartOnce() {
  const [starting, setStarting] = useState<string | null>(null);
  useEffect(() => {
    // Pressed before React took over.
    const frame = requestAnimationFrame(() => {
      if (document.documentElement.dataset.connectStarted) setStarting((button) => button ?? "sign-in");
    });
    // Going back from the provider can restore this page as it was left.
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      delete document.documentElement.dataset.connectStarted;
      setStarting(null);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  const submitting = (button: string) => (event: React.FormEvent) => {
    if (starting) event.preventDefault();
    else setStarting(button);
  };
  return { starting, submitting };
}

type Start = ReturnType<typeof useStartOnce>;

function SignInButton({ service, starting }: { service: string; starting: string | null }) {
  const { t } = useLocale();
  const opening = starting === "sign-in";
  return (
    <Button type="submit" disabled={starting !== null} aria-busy={opening} className={cn(authButtonClass, "h-12")}>
      {t(opening ? "connectOpening" : "connectGoTo", { service })}
      {opening
        ? <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
        : <ArrowRight className="size-4" strokeWidth={2} />}
    </Button>
  );
}

/** Accounts that already work, for someone who would rather use one than sign in again. */
function UseExisting({ request, start }: { request: ConnectRequest; start: Start }) {
  const { t } = useLocale();
  if (!request.usable.length) return null;
  return (
    <div className="space-y-3">
      <p className="text-[14px] text-muted-foreground">{t("connectUseHint")}</p>
      {request.usable.map((account) => (
        <form key={account.id} method="post" action="/api/connect/start" onSubmit={start.submitting(account.id)}>
          <input type="hidden" name="token" value={request.token} />
          <input type="hidden" name="use" value={account.id} />
          <Button type="submit" variant="outline" disabled={start.starting !== null} aria-busy={start.starting === account.id} className={authButtonClass}>
            <span className="min-w-0 truncate">{t("connectUseAccount", { label: account.label })}</span>
            {request.chooseScope ? <span className="shrink-0 text-[13px] font-normal text-muted-foreground">{t(SCOPE_LABEL[account.scope])}</span> : null}
          </Button>
        </form>
      ))}
    </div>
  );
}

/** What a new account needs before it is connected, prefilled: its name and, when the chat left it open, who can use it. */
function AccountFields({ request, refused, onScope }: {
  request: ConnectRequest;
  /** The name that another account already has. */
  refused: string | null;
  onScope?: (scope: "personal" | "team") => void;
}) {
  const { t } = useLocale();
  const service = request.serviceName;
  const [taken, setTaken] = useState(refused !== null);
  const name = useRef<HTMLInputElement>(null);
  const suggest = (scope: "personal" | "team") => suggestAccountName({
    scope,
    userName: request.memberName,
    service,
    taken: request.takenNames,
  });
  const scope = request.scope;
  const [forTeam, setForTeam] = useState(scope === "team");
  const given = request.givenName && !request.takenNames.includes(request.givenName) ? request.givenName : null;
  // A name the person has not touched follows the choice.
  const pick = (next: "personal" | "team") => {
    const field = name.current;
    if (field && [suggest("personal"), suggest("team")].includes(field.value)) field.value = suggest(next);
    setForTeam(next === "team");
    onScope?.(next);
  };
  // A choice made before the page's script ran.
  useEffect(() => {
    const chosen = name.current?.form && new FormData(name.current.form).get("scope");
    if (chosen === "personal" || chosen === "team") pick(chosen);
    // Only once, when the page's script takes over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <div className="space-y-2">
        <label htmlFor="connect-account-name" className="block text-[14px] font-medium">{t("connectorDialogAccountName")}</label>
        <Input
          ref={name}
          id="connect-account-name"
          name="label"
          autoComplete="off"
          required
          pattern=".*\S.*"
          maxLength={ACCOUNT_NAME_MAX}
          defaultValue={refused ?? given ?? suggest(scope)}
          onChange={() => setTaken(false)}
          aria-invalid={taken}
          aria-describedby={taken ? "connect-account-name-error" : request.credentials ? undefined : "connect-account-name-hint"}
        />
        {taken ? (
          <p id="connect-account-name-error" role="alert" className="text-[13px] text-destructive">{t("connectorErrorLabelTaken", { name: refused ?? "" })}</p>
        ) : request.credentials ? null : (
          <p id="connect-account-name-hint" className="text-[13px] leading-relaxed text-muted-foreground">{t("connectAccountHint", { service })}</p>
        )}
      </div>
      {request.chooseScope ? (
        <fieldset>
          <legend className="mb-2 text-[14px] font-medium">{t("connectorAccessWho")}</legend>
          <div className="flex rounded-lg bg-accent p-[3px] dark:bg-muted">
            {(["personal", "team"] as const).map((option) => (
              <label key={option} className="relative flex min-h-9 flex-1 items-center justify-center rounded-sm border border-transparent px-2 text-[14px] font-medium text-foreground/70 hover:text-foreground has-checked:border-border has-checked:bg-card has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring">
                <input type="radio" name="scope" value={option} defaultChecked={option === scope} onChange={() => pick(option)} className="absolute inset-0 m-0 size-full cursor-pointer opacity-0" />
                {t(SCOPE_LABEL[option])}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {forTeam ? <p role="status" className="rounded-lg bg-muted px-4 py-3 text-[14px] leading-relaxed">{t(accountContentNotice(request.service))}</p> : null}
      {request.inRoom ? <p className="text-[13px] leading-relaxed text-muted-foreground">{t("connectRoomResults")}</p> : null}
    </>
  );
}

function NameAccount({ request, start }: { request: ConnectRequest; start: Start }) {
  return (
    <form method="post" action="/api/connect/start" onSubmit={start.submitting("sign-in")} className="space-y-6">
      <input type="hidden" name="token" value={request.token} />
      <AccountFields request={request} refused={request.takenName ?? null} />
      <SignInButton service={request.serviceName} starting={start.starting} />
    </form>
  );
}

/** For a service without a sign-in page: the key or other values are entered here and go to the server only. */
function EnterCredentials({ request, form }: { request: ConnectRequest; form: NonNullable<ConnectRequest["credentials"]> }) {
  const { t } = useLocale();
  const service = request.serviceName;
  const [method, setMethod] = useState(form.methods[0]!);
  const [apiKey, setApiKey] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [team, setTeam] = useState(request.scope === "team");
  const [name, setName] = useState({ refused: null as string | null, tries: 0 });
  const [error, setError] = useState<{ code: unknown; detail: unknown } | null>(null);
  const [saving, setSaving] = useState(false);
  // Nothing is saved before React takes over, and a key pasted earlier would be erased, so the fields and the button wait for it.
  const [ready, setReady] = useState(false);
  useEffect(() => { const frame = requestAnimationFrame(() => setReady(true)); return () => cancelAnimationFrame(frame); }, []);
  // Asked for before the values, which a trip to the login page would lose.
  const signIn = team && Boolean(request.teamNeedsSignIn);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const chosen = new FormData(event.currentTarget);
    const label = chosen.get("label");
    if (signIn) {
      const back = new URLSearchParams({ scope: "team", ...(typeof label === "string" ? { name: label } : {}) });
      window.location.assign(loginHref(`/connect/${request.token}?${back}`));
      return;
    }
    setSaving(true);
    setError(null);
    const { body } = await sendJson("/api/connect/credentials", "POST", {
      token: request.token,
      ...(request.account ? {} : { label, scope: team ? "team" : "personal" }),
      method,
      ...(method === "api_key" ? { apiKey: apiKey.trim(), extra: values } : { values }),
    });
    if (typeof body.location === "string") {
      window.location.assign(body.location);
      return;
    }
    setSaving(false);
    if (body.error === "label_taken" && typeof label === "string") setName(({ tries }) => ({ refused: label, tries: tries + 1 }));
    else setError({ code: body.error, detail: body.detail });
  }
  return (
    <form method="post" onSubmit={(event) => void submit(event)} className="space-y-6">
      {request.account ? null : (
        <AccountFields key={name.tries} request={{ ...request, scope: team ? "team" : "personal" }} refused={name.refused} onScope={(scope) => setTeam(scope === "team")} />
      )}
      {signIn ? <Notice>{t("connectSignInRequired", { service })}</Notice> : (
        <>
          {form.methods.length > 1 ? (
            <Tabs value={method} onValueChange={(value) => { setMethod(form.methods.find((item) => item === value) ?? method); setValues({}); }}>
              <TabsList aria-label={t("connectorDialogMethod")}>
                {form.methods.map((item) => (
                  <TabsTrigger key={item} value={item}>{t(item === "api_key" ? "connectorModeApiKey" : "connectorModeCustom")}</TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : null}
          <fieldset disabled={!ready} className="min-w-0 space-y-6">
            <CredentialInputs form={form} method={method} apiKey={apiKey} onApiKey={setApiKey} values={values}
              onValue={(key, value) => setValues((current) => ({ ...current, [key]: value }))} />
          </fieldset>
        </>
      )}
      {error ? <p role="alert" className="text-[13px] text-destructive"><ConnectionError {...error} /></p> : null}
      <Button type="submit" disabled={!ready || saving} aria-busy={saving} className={cn(authButtonClass, "h-12")}>
        {signIn ? t("connectSignInToContinue") : t("connectorDialogConnect", { name: service })}
        {saving ? <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" /> : null}
      </Button>
    </form>
  );
}

/** Signs this browser out and comes back to the link after the next sign-in. The server decides what the page shows, so it loads again. */
function SwitchAccountButton() {
  const { t } = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function onSwitch() {
    setBusy(true);
    const result = await authClient.signOut();
    if (result.error) {
      setBusy(false);
      toast.error(t("accountErrorSignOut"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    // A name and scope the person already picked are in the query.
    const url = new URL(window.location.href);
    url.searchParams.delete("stay");
    router.replace(loginHref(url.pathname + url.search));
    router.refresh();
  }
  return (
    <Button className={authButtonClass} disabled={busy} aria-busy={busy} onClick={() => void onSwitch()}>
      {t("inviteSwitchAccount")}
    </Button>
  );
}

/** What a chat sign-in link is for. Nothing happens until the person presses a button, which posts the form. */
export function ConnectRequestView({ request }: { request: ConnectRequest | null }) {
  const { t } = useLocale();
  const start = useStartOnce();
  if (!request) {
    return <ConnectResult tone="muted" icon={<Link2Off className="size-5" />} title={t("connectDoneExpiredTitle")} body={t("connectExpired")} />;
  }
  const service = request.serviceName;
  const naming = request.kind === "connector" && (request.mode === "oauth" || request.mode === "credentials") && !request.account;
  const title = request.account
    ? t("connectReconnectTitle", { service })
    : naming && request.usable.length
      ? t("connectAnotherTitle", { service })
      : request.scope === "team"
        ? t("connectTeamTitle", { service })
        : t("connectPersonalTitle", { service });
  const showScope = !(naming && request.chooseScope);
  const scopeNamesTeam = showScope && request.scope === "team" && !request.account;
  const scope = request.account
    ? t(!request.missingAccess ? "connectScopeReconnect" : request.credentials ? "connectScopeMissingKeyAccess" : "connectScopeMissingAccess", { label: request.account })
    : request.scope === "team"
      ? t("connectScopeTeam", { org: request.orgName })
      : t("connectScopePersonal", { name: request.memberName });
  const steps = [t("connectStepSignIn", { service }), t("connectStepResume")];
  return (
    <AuthShell>
      <StartOnceScript />
      <Panel>
        <div className={cn(SECTION, "pt-8 pb-7")}>
          <Pairing serviceName={service} iconUrl={request.iconUrl} />
          <h1 className="mt-7 text-[26px] leading-[1.25] font-semibold tracking-[-0.01em] text-balance">{title}</h1>
          {!scopeNamesTeam && <p className="mt-2 text-[14px] font-medium wrap-anywhere">{t("connectTargetTeam", { org: request.orgName })}</p>}
          {showScope && <p className="mt-2 text-[14px] text-muted-foreground wrap-anywhere">{scope}</p>}
        </div>

        <div className={cn(SECTION, "space-y-6 border-t border-border pt-6 pb-7")}>
          {request.bank && request.mode === "oauth" ? <p className="text-[14px] leading-relaxed text-muted-foreground">{t("connectBankNotice")}</p> : null}
          {request.signedInAsOther ? (
            <>
              <Notice>{t("connectWrongAccount", { name: request.memberName })}</Notice>
              <SwitchAccountButton />
            </>
          ) : request.notForAdmin ? (
            <Notice>{t("connectAskAdmin", { name: request.memberName, service })}</Notice>
          ) : request.adminRequired ? (
            <>
              <Notice>{t("connectAdminRequired")}</Notice>
              <Link href={`/login?next=${encodeURIComponent(`/connect/${request.token}`)}`} className={cn(buttonVariants(), authButtonClass)}>
                {t("connectSignInAsAdmin")}
              </Link>
            </>
          ) : request.signInRequired ? (
            <>
              <Notice>{t("connectSignInRequired", { service })}</Notice>
              <Link href={`/login?next=${encodeURIComponent(`/connect/${request.token}`)}`} className={cn(buttonVariants(), authButtonClass)}>
                {t("connectSignInToContinue")}
              </Link>
            </>
          ) : naming || request.credentials ? (
            <>
              {request.credentials ? <EnterCredentials request={request} form={request.credentials} /> : <NameAccount request={request} start={start} />}
              {request.usable.length ? <div className="border-t border-border pt-6"><UseExisting request={request} start={start} /></div> : null}
            </>
          ) : (
            <>
              {request.mode === "oauth" ? <Steps items={steps} /> : null}
              <div className="space-y-3">
                <UseExisting request={request} start={start} />
                {request.mode === "oauth" ? (
                  <form method="post" action="/api/connect/start" onSubmit={start.submitting("sign-in")}>
                    <input type="hidden" name="token" value={request.token} />
                    <SignInButton service={service} starting={start.starting} />
                  </form>
                ) : (
                  <Notice>{t(request.mode === "setup_required" ? "connectUnavailable" : "connectUnsupported", { service })}</Notice>
                )}
              </div>
            </>
          )}
          {request.mode === "oauth" && request.adminApproval && !request.signedInAsOther && !request.adminRequired && !request.signInRequired ? (
            <div className="border-t border-border pt-6"><AdminApprovalLink approval={request.adminApproval} surface="chat" /></div>
          ) : null}
        </div>

        <PanelFooter icon={<ShieldCheck className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} />}>
          {t("connectOnlyFor", { name: request.memberName })}
        </PanelFooter>
      </Panel>
    </AuthShell>
  );
}

/** Where a member goes on from an app's browser. This one does not know them yet: the button signs them in, then opens the service. */
export function HandoffView({ token, memberName, update, service }: {
  token: string;
  memberName: string;
  update: string;
  service: { id: string; name: string; iconUrl: string | null };
}) {
  const { t } = useLocale();
  const start = useStartOnce();
  return (
    <AuthShell>
      <StartOnceScript />
      <Panel>
        <div className={cn(SECTION, "pt-8 pb-7")}>
          <Pairing serviceName={service.name} iconUrl={service.iconUrl} />
          <h1 className="mt-7 text-[26px] leading-[1.25] font-semibold tracking-[-0.01em] text-balance">{t("connectPersonalTitle", { service: service.name })}</h1>
          <p className="mt-2 text-[14px] text-muted-foreground">{t("connectScopePersonal", { name: memberName })}</p>
        </div>
        <form method="post" action="/api/connect/start" onSubmit={start.submitting("sign-in")} className={cn(SECTION, "border-t border-border pt-6 pb-7")}>
          <input type="hidden" name="token" value={token} />
          <input type="hidden" name="update" value={update} />
          <input type="hidden" name="service" value={service.id} />
          <SignInButton service={service.name} starting={start.starting} />
        </form>
        <PanelFooter icon={<ShieldCheck className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} />}>
          {t("connectOnlyFor", { name: memberName })}
        </PanelFooter>
      </Panel>
    </AuthShell>
  );
}

const DONE: Record<string, { title: TranslationKey; body: TranslationKey; tone: Tone }> = {
  connected: { title: "connectDoneConnectedTitle", body: "connectConnected", tone: "success" },
  used: { title: "connectDoneUsedTitle", body: "connectUsed", tone: "success" },
  processing: { title: "connectDoneProcessingTitle", body: "connectProcessing", tone: "waiting" },
  failed: { title: "connectDoneFailedTitle", body: "connectFailed", tone: "error" },
  expired: { title: "connectDoneExpiredTitle", body: "connectExpired", tone: "muted" },
  admin_required: { title: "connectDoneBlockedTitle", body: "connectAdminRequired", tone: "error" },
  unavailable: { title: "connectDoneBlockedTitle", body: "connectUnavailable", tone: "error" },
  unsupported: { title: "connectDoneBlockedTitle", body: "connectUnsupported", tone: "error" },
  error: { title: "connectDoneBlockedTitle", body: "connectError", tone: "error" },
};

/** Failures that a new link alone cannot fix: say what to do first. */
const FAILED_BODY: Record<string, TranslationKey> = {
  wrong_workspace: "connectWrongWorkspace",
  workspace_taken: "slackResultWorkspaceTaken",
};

type Tone = "success" | "waiting" | "error" | "muted";

const TONE_CLASS: Record<Tone, string> = {
  success: "bg-primary text-primary-foreground",
  waiting: "border border-border text-primary",
  error: "border border-destructive/30 bg-destructive/5 text-destructive",
  muted: "rounded-xl border border-border bg-muted text-muted-foreground",
};

function ConnectResult({ tone, icon, title, body, children, pairing, footer, account }: {
  tone: Tone;
  icon: React.ReactNode;
  title: string;
  body?: string;
  children?: React.ReactNode;
  pairing?: React.ReactNode;
  footer?: React.ReactNode;
  /** Shows who is signed in, when that decides the result. */
  account?: boolean;
}) {
  return (
    <AuthShell account={account}>
      <Panel>
        <div className={cn(SECTION, "pt-8 pb-7")}>
          {pairing ?? <span className={cn("flex size-11 items-center justify-center", TONE_CLASS[tone])}>{icon}</span>}
          <h1 className="mt-7 text-[26px] leading-[1.25] font-semibold tracking-[-0.01em] text-balance">{title}</h1>
          {body ? <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{body}</p> : null}
          {children}
        </div>
        {footer ? <PanelFooter>{footer}</PanelFooter> : null}
      </Panel>
    </AuthShell>
  );
}

/** The result of a chat sign-in. While the provider has not reported back yet, it checks again every few seconds. */
export function ConnectDoneView({ state, service, iconUrl, channelIcon, delivery, code, fromApp }: {
  state: string;
  service: string;
  iconUrl: string | null;
  channelIcon?: BrandChannelId | null;
  delivery: string;
  code: string;
  /** The native client opened this browser: no chat waits, and the way on is back to the app. */
  fromApp: boolean;
}) {
  const { t } = useLocale();
  const processing = state === "processing";
  useEffect(() => {
    if (!processing) return;
    const timer = window.setTimeout(() => window.location.replace("/connect/callback"), 3000);
    return () => window.clearTimeout(timer);
  }, [processing]);
  const done = DONE[state] ?? DONE.expired!;
  const ended = !fromApp && ["connected", "used"].includes(state) && delivery !== "delivered";
  // The app's button is not "Add to Slack", so an approval that got lost reads as one that did not finish.
  const failure = fromApp ? slackResultNotice(code === "invalid_state" ? "exchange_failed" : code)?.key : undefined;
  const icon = {
    success: <Check className="size-5" strokeWidth={3} />,
    waiting: <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" />,
    error: <CircleAlert className="size-5" />,
    muted: <Clock className="size-5" />,
  }[done.tone];
  const pairing = service && done.tone === "success"
    ? <Pairing serviceName={service} iconUrl={iconUrl} channelIcon={channelIcon} linked />
    : undefined;
  return (
    <ConnectResult
      tone={done.tone}
      icon={icon}
      pairing={pairing}
      title={t(done.title, { service })}
      body={!fromApp ? t((state === "failed" && Object.hasOwn(FAILED_BODY, code) && FAILED_BODY[code]) || done.body, { service, code }) : failure && state !== "connected" ? t(failure) : undefined}
      account={fromApp}
      footer={processing ? null : t("connectCloseHint")}
    >
      {ended ? <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">{t(delivery === "asked" ? "connectChatAsks" : "connectChatEnded")}</p> : null}
      {fromApp ? <a href="waka://chat-apps" className={cn(buttonVariants(), authButtonClass, "mt-6")}>{t("nativeSignInOpen")}</a> : null}
    </ConnectResult>
  );
}

/** Microsoft's answer to an administrator who opened an approval link. */
export function AdminApprovalResultView({ approved }: { approved: boolean }) {
  const { t } = useLocale();
  const observed = useRef(false);
  useEffect(() => {
    if (observed.current) return;
    observed.current = true;
    trackProductEvent("waka_admin_approval_interacted", { surface: "result", action: approved ? "approved" : "declined" });
  }, [approved]);
  return (
    <ConnectResult
      tone={approved ? "success" : "error"}
      icon={approved ? <Check className="size-5" strokeWidth={3} /> : <CircleAlert className="size-5" />}
      title={t(approved ? "adminApprovalDoneTitle" : "adminApprovalDeclinedTitle")}
      body={t(approved ? "adminApprovalDone" : "adminApprovalDeclined")}
      footer={t("connectCloseHint")}
    />
  );
}
