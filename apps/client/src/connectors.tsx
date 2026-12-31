import { batch, cleanup, effect, lifecycle, openUrl, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { ConnectorAccount, ConnectorCatalog, ConnectorDetail, ConnectorField, ConnectorMethod, ConnectorService, ConnectorSignIn } from "../../../packages/protocol/src/api";
import { ACCOUNT_NAME_MAX, suggestAccountName } from "../../../packages/protocol/src/connector-account-name";
import { AskPanel, createAsked } from "./ask-colleague";
import { confirm } from "./confirm";
import { Choices, edge, inset, named, small, Views } from "./places-ui";
import { ServiceTile } from "./services";
import { api, get, me, myTeam, openLink, teamPath, webPage } from "./session";
import { Blank, Chip, Cta, dense, divided, Field, Panel, panelHeight, Trouble, Waiting as Loading } from "./ui";

type Scope = "personal" | "team";
type Fault = "failed" | "rejected" | "expired" | "taken";
/** A sign-in that is open in the browser, and the name for its new account. */
type Waiting = { connectionId: string; until: number; label: string };

const POLL_MS = 2_500;
/** A sign-in link of the connector service works this long. */
const SIGN_IN_MS = 10 * 60_000;
const METHODS: ConnectorMethod[] = ["oauth", "api_key", "custom"];
/** The field of an API key itself, beside the extra fields a service names. */
const KEY = "";

/** Services whose account is a mailbox. Whoever can use one can also read its sign-in codes and password resets. The web console has the same list in `mailbox-services.ts`. */
const MAILBOXES = new Set(["gmail", "outlook", "zoho_mail", "generic_imap", "qq_mail", "netease_mail", "netease_enterprise_mail", "agent_mail", "porteden"]);

/** Whether the member has an account of this service. */
export const inUse = ({ accounts }: ConnectorService) => accounts.active + accounts.reconnecting + accounts.expired > 0;

/** The services Setall can work in, and the accounts this member can use. The server says what is connected. */
export function createConnectors() {
  const catalog = signal<ConnectorCatalog | null>(null);
  const failed = signal(false);
  /** The service whose sheet is open, and what the server says about it. */
  const open = signal<ConnectorService | null>(null);
  /** The open service has a page of its own instead of the sheet. It stays when an account was added. */
  const paged = signal(false);
  const detail = signal<ConnectorDetail | null>(null);
  /** The form for a new account, or for one to connect again. A service without accounts shows it at once. */
  const form = signal<{ account: ConnectorAccount | null } | null>(null);
  const picked = signal<ConnectorMethod | null>(null);
  const scope = signal<Scope>("personal");
  /** What the member calls a new account. Until they write something, the form shows what it gets otherwise. */
  const label = signal<string | null>(null);
  const values = signal<Record<string, string>>({});
  const waiting = signal<Waiting | null>(null);
  const busy = signal(false);
  const fault = signal<Fault | null>(null);
  /** The service that was connected last. */
  const joined = signal<string | null>(null);

  const path = (rest = "") => teamPath(`connectors${rest}`);
  const readDetail = async (service: ConnectorService) => get<ConnectorDetail>(await path(`/${service.service}/accounts`));

  async function load() {
    failed.set(false);
    try {
      catalog.set(await get<ConnectorCatalog>(await path()));
    } catch {
      failed.set(true);
    }
  }

  async function loadDetail(service: ConnectorService) {
    failed.set(false);
    const next = await readDetail(service).catch(() => null);
    if (open() !== service) return;
    batch(() => {
      if (next) detail.set(next);
      else failed.set(true);
      if (next && !next.accounts.length && !paged()) add();
    });
  }

  /** Puts the form away, with the secrets typed into it. */
  const clear = () => batch(() => { form.set(null); picked.set(null); scope.set("personal"); label.set(null); values.set({}); waiting.set(null); fault.set(null); });

  function show(service: ConnectorService | null) {
    const changed = open() !== null;
    batch(() => { clear(); detail.set(null); open.set(service); paged.set(false); failed.set(false); });
    if (service) void loadDetail(service);
    else if (changed) void load();
  }
  /** Opens a service on a page of its own. */
  const visit = (service: ConnectorService) => batch(() => { show(service); paged.set(true); });

  /** Asks for a new account. It is the member's own until they choose to share it. */
  const add = () => batch(() => { clear(); form.set({ account: null }); });

  const proposed = () => suggestAccountName({ scope: scope(), userName: me()?.user?.name, service: open()?.displayName ?? "", taken: detail()?.accounts.map((account) => account.label) });
  /**
   * The name to ask the server for. A teammate's private account, which the member cannot see, may have the proposed one. So the server
   * names a private account itself, in the same way and with a number when it must. It would call the team's account after the member.
   */
  const chosen = () => (label() ?? (scope() === "team" ? proposed() : "")).trim();

  const asked = () => form() ?? (!paged() && detail()?.accounts.length === 0 ? { account: null } : null);
  const methods = () => METHODS.filter((method) => detail()?.service.modes.includes(method));
  const method = () => picked() ?? methods()[0];
  const fields = (): ConnectorField[] => {
    const service = detail()?.service;
    if (!service || method() === "oauth") return [];
    if (method() === "custom") return service.customFields;
    return [{ key: KEY, label: service.apiKeyLabel, description: service.apiKeyDescription, required: true, secret: true }, ...service.apiKeyFields];
  };
  const ready = () => !!method() && fields().every((field) => !field.required || values()[field.key]?.trim());

  /** One action at a time. */
  async function run(act: () => Promise<Fault | null>) {
    if (busy()) return;
    batch(() => { busy.set(true); fault.set(null); });
    const result = await act().catch(() => "failed" as const);
    batch(() => { busy.set(false); fault.set(result); });
    if (result) Haptics.notification("error");
  }

  /** Closes the sheet and shows the service among the member's own. A page stays, and shows the new account. */
  function connected(service: ConnectorService) {
    batch(() => {
      clear();
      if (!paged()) { open.set(null); detail.set(null); }
      joined.set(service.service);
    });
    Haptics.notification("success");
    if (paged()) void loadDetail(service);
    void load();
  }

  /** Opens a service, and goes straight to its sign-in when that is all it takes. Whether the member can use it already. */
  async function start(service: ConnectorService) {
    batch(() => { clear(); joined.set(null); detail.set(null); open.set(service); paged.set(false); failed.set(false); });
    await loadDetail(service);
    if (open() !== service) return false;
    if (detail()?.accounts.some(({ status }) => status === "active")) {
      open.set(null);
      return true;
    }
    // Nobody was asked who may use it, so it is the member's own.
    if (methods().length === 1 && method() === "oauth") {
      batch(() => { scope.set("personal"); label.set(null); });
      await connect();
    }
    return false;
  }

  const connect = (account: ConnectorAccount | null = asked()?.account ?? null) => run(async () => {
    const service = open();
    const by = method();
    if (!service || !by) return "failed";
    const name = account ? "" : chosen();
    const target = account ? { connectionId: account.id } : { scope: scope(), ...(name && { label: name }) };
    const { [KEY]: apiKey = "", ...extra } = values();
    const response = await api(await path(`/${service.service}/${by.replace("_", "-")}?from=app`), {
      method: "POST", body: { ...target, ...(by === "api_key" ? { apiKey: apiKey.trim(), extra } : by === "custom" ? { values: extra } : {}) },
    });
    const body = await response.json() as Partial<ConnectorSignIn> & { error?: string };
    if (open() !== service) return null;
    if (!response.ok) return body.error === "credential_rejected" ? "rejected" : body.error === "label_taken" ? "taken" : "failed";
    if (by !== "oauth") {
      connected(service);
      return null;
    }
    if (!body.connectionId || !body.authorizationUrl?.startsWith("https://")) return "failed";
    waiting.set({ connectionId: body.connectionId, until: Date.now() + SIGN_IN_MS, label: name });
    void openUrl(body.authorizationUrl);
    return null;
  });

  /** A service with one way in, its own sign-in, needs no form. */
  function reconnect(account: ConnectorAccount) {
    clear();
    if (methods().length === 1 && method() === "oauth") return void connect(account);
    form.set({ account });
  }

  async function disconnect(account: ConnectorAccount) {
    const service = open();
    if (!service || busy() || !await confirm({ title: t("apps.unlink_title", { app: account.label }), about: t("connectors.unlink_body"), yes: t("apps.unlink") })) return;
    await run(async () => {
      const response = await api(await path(`/${service.service}/accounts/${account.id}`), { method: "DELETE" });
      if (!response.ok) return "failed";
      await Promise.all([loadDetail(service), load()]);
      return null;
    });
  }

  let naming: Waiting | null = null;
  /** The server only checks that the name of a sign-in is free, and names the account itself. When it refuses the name now, that one stays. */
  async function rename(service: ConnectorService, account: ConnectorAccount, name: string) {
    await api(await path(`/${service.service}/accounts/${account.id}`), { method: "PATCH", body: { label: name } }).catch(() => null);
  }

  /** Reading the accounts also makes the server ask whether the sign-in is done. */
  async function check(current: Waiting) {
    const service = open();
    const next = service && await readDetail(service).catch(() => null);
    if (!service || !next || waiting() !== current || naming === current) return;
    const account = next.accounts.find((item) => item.id === current.connectionId);
    if (account?.status === "active") {
      if (current.label && current.label !== account.label) {
        naming = current;
        await rename(service, account, current.label);
        if (waiting() !== current) return;
      }
      detail.set(next);
      return connected(service);
    }
    // Only an account that was connected before shows up again when its sign-in did not finish.
    if (account?.status === "expired") batch(() => { detail.set(next); waiting.set(null); fault.set("failed"); });
    else if (current.until <= Date.now()) batch(() => { waiting.set(null); fault.set("expired"); });
  }

  /** Checks while the page is on screen, and at once when the person comes back to the app. */
  function watch() {
    effect(() => {
      const current = waiting();
      if (!current || lifecycle() === "background") return;
      void check(current);
      const timer = setInterval(() => void check(current), POLL_MS);
      cleanup(() => clearInterval(timer));
    });
  }

  const find = (id: string) => catalog()?.services.find(({ service }) => service === id) ?? null;
  /** What the member has, and what else there is, the most used first. */
  const mine = () => catalog()?.services.filter(inUse) ?? [];
  const others = () => catalog()?.services.filter((service) => !inUse(service)) ?? [];

  return { catalog, failed, find, mine, others, open, paged, detail, form, asked, picked, methods, method, fields, scope, label, proposed, values, ready, waiting, busy, fault, joined, load, loadDetail, show, visit, add, start, clear, connect, reconnect, disconnect, watch };
}

export type ConnectorsState = ReturnType<typeof createConnectors>;

function AccountRow(props: { state: ConnectorsState; account: ConnectorAccount; first: boolean }) {
  const { busy, waiting, reconnect, disconnect } = props.state;
  const about = () => {
    const { status, sharedBy, accessScope } = props.account;
    if (waiting()?.connectionId === props.account.id) return t("apps.in_browser");
    if (status !== "active") return t(status === "expired" ? "connectors.expired" : "connectors.reconnecting");
    return sharedBy ? t("connectors.shared_by", { name: sharedBy.name }) : t(`connectors.${accessScope}`);
  };
  return (
    <View testID="account" class={`py-3.5 ${divided(props.first ? 0 : 1)}`}>
      <Text class={`${named()} text-foreground`}>{props.account.label}</Text>
      <Text accessibilityLiveRegion="polite" class={`${small()} ${props.account.status === "expired" ? "text-destructive" : "text-muted-foreground"}`}>{about()}</Text>
      <If when={props.account.canManage}>
        <View class="mt-2.5 flex-row flex-wrap gap-2">
          <If when={props.account.status === "expired"}><Chip solid label={t("connectors.reconnect")} about={props.account.label} disabled={busy()} onPress={() => reconnect(props.account)} /></If>
          <Chip label={t("apps.unlink")} about={props.account.label} disabled={busy()} onPress={() => void disconnect(props.account)} />
        </View>
      </If>
    </View>
  );
}

/** What a service asks for before it lets Setall in: what the account is called and who may use it, the way to connect, and its fields. */
export function ConnectFields(props: { state: ConnectorsState; account: ConnectorAccount | null }) {
  const { open, methods, method, picked, fields, values, scope, label, proposed, busy } = props.state;
  const name = (field: ConnectorField) => field.label ?? (field.key === KEY ? t("connectors.api_key") : field.key);
  return (
    <View testID="connect-form" class="gap-4">
      <If when={!props.account}>
        <Field label={t("connectors.name")} value={label() ?? proposed()} maxLength={ACCOUNT_NAME_MAX} disabled={busy()} onChange={label.set} />
        <Choices<Scope>
          label={t("connectors.scope")}
          disabled={busy()}
          options={[{ value: "personal", title: t("connectors.of_personal"), about: t("connectors.private_about") }, { value: "team", title: t("connectors.of_team"), about: t("connectors.team_about", { team: myTeam()?.name ?? "" }) }]}
          value={scope()}
          onChange={(next) => scope.set(next)}
        />
        {/* What teammates can then see, before anyone shares it. */}
        <If when={scope() === "team"}>
          <View class="rounded-lg bg-muted px-4 py-3">
            <Text accessibilityLiveRegion="polite" class={`text-pretty text-foreground ${dense() ? "text-sm" : "text-[15px] leading-[22px]"}`}>{t(MAILBOXES.has(open()?.service ?? "") ? "connectors.sees_all_mail" : "connectors.sees_all")}</Text>
          </View>
        </If>
      </If>
      <If when={methods().length > 1}>
        <View class="gap-2">
          <Text class="text-sm font-medium text-foreground">{t("connectors.method")}</Text>
          <Views label={t("connectors.method")} options={methods().map((value) => ({ value, label: t(`connectors.${value}`) }))} value={method() ?? "oauth"} onChange={(next) => batch(() => { picked.set(next); values.set({}); })} />
        </View>
      </If>
      <Each of={fields()} key={(field) => field.key}>
        {(field) => (
          <Field
            label={name(field())}
            note={field().description}
            secret={field().secret}
            disabled={busy()}
            value={values()[field().key] ?? ""}
            onChange={(value) => values.update((all) => ({ ...all, [field().key]: value }))}
          />
        )}
      </Each>
    </View>
  );
}

/** Why nobody can connect a service here yet. */
export function blockedText(state: ConnectorsState) {
  const detail = state.detail();
  if (!detail || state.methods().length) return null;
  if (!detail.service.modes.includes("setup_required")) return t("connectors.unsupported");
  return t(detail.canManage ? "connectors.setup_admin" : "connectors.setup_member");
}

/**
 * One service over the page: its accounts, or what it takes to connect one. For a service that someone else runs, the member picks who
 * that is, or with `onAsk` invites them first, while the team has nobody to pick.
 */
export function ServicePanel(props: { state: ConnectorsState; onAsk?: () => void }) {
  const { state } = props;
  state.watch();
  /** The service to ask a colleague for, which the panel makes room for. */
  const asking = signal<ConnectorService | null>(null);
  const label = () => {
    if (!state.asked()) return t("connectors.add");
    return state.method() === "oauth" ? t("connectors.continue", { name: state.open()?.displayName ?? "" }) : t("apps.connect");
  };
  return (
    <>
      <Panel
        open={state.open() !== null && !state.paged()}
        size={448}
        title={state.open()?.displayName ?? ""}
        onBack={state.form() && state.detail()?.accounts.length ? state.clear : undefined}
        onClose={() => state.show(null)}
      >
        <Scroll style={{ maxHeight: panelHeight() }} contentClass={`pb-2 ${inset()}`} keyboardShouldPersistTaps="handled">
          <If when={state.open()}>
            {(service) => (
              <View class="flex-row items-center gap-3.5 pb-1 pt-3">
                <ServiceTile service={service().service} size={dense() ? 40 : 48} url={service().iconUrl} name={service().displayName} />
                <Text class={`shrink flex-1 text-pretty text-muted-foreground ${dense() ? "text-sm" : "text-[15px] leading-[22px]"}`}>{service().description ?? service().displayName}</Text>
              </View>
            )}
          </If>
          <If when={state.failed()}><Blank text={t("common.load_failed")} onRetry={() => { const service = state.open(); if (service) void state.loadDetail(service); }} /></If>
          <If when={state.detail()} else={<If when={!state.failed()}><Loading /></If>}>
            {(detail) => (
              <View>
                <If when={!state.form()}>
                  <Each of={detail().accounts} key={(account) => account.id}>
                    {(account, index) => <AccountRow state={state} account={account()} first={!index()} />}
                  </Each>
                </If>
                <If when={blockedText(state)}>{(text) => <Text class={`pt-3 text-pretty text-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{text()}</Text>}</If>
                <If when={state.methods().length ? state.asked() : null}>{(form) => <View class="pt-3"><ConnectFields state={state} account={form().account} /></View>}</If>
              </View>
            )}
          </If>
        </Scroll>
        <View class={`gap-2 pt-3 ${edge()}`}>
          <Trouble class={dense() ? "" : "px-2"} text={state.fault() && t(`connectors.fault_${state.fault()!}`)} />
          <If when={state.asked() && state.waiting()}><Text accessibilityLiveRegion="polite" class={`text-muted-foreground ${dense() ? "" : "px-2"} ${small()}`}>{t("apps.in_browser")}</Text></If>
          <If when={state.detail() && state.methods().length}>
            <Cta
              look={state.asked() && !state.waiting() ? "solid" : "pale"}
              label={label()}
              disabled={state.busy() || (!!state.asked() && !state.ready())}
              onPress={() => state.asked() ? void state.connect() : state.add()}
            />
          </If>
          <If when={state.detail()?.canManage && !state.methods().length && state.detail()?.service.modes.includes("setup_required")}>
            <Cta label={t("connectors.console")} onPress={() => openLink(webPage(`/connector/${state.open()?.service ?? ""}`))} />
          </If>
          <If when={state.detail() && !state.detail()?.accounts.length && !state.waiting() ? state.open() : null}>
            {(service) => (
              <If when={props.onAsk} else={<Cta look="plain" label={t("ask.someone")} onPress={() => { const wanted = service(); state.show(null); asking.set(wanted); }} />}>
                {(ask) => <Cta look="plain" label={t("connectors.someone_else")} onPress={() => { state.show(null); ask()(); }} />}
              </If>
            )}
          </If>
        </View>
      </Panel>
      <AskPanel open={asking() !== null} service={asking()?.service ?? ""} name={asking()?.displayName ?? ""} onAsked={() => { const service = asking(); if (service) createAsked().add(service.service); }} onClose={() => asking.set(null)} />
    </>
  );
}
