import { batch, cleanup, effect, lifecycle, openUrl, Scroll, signal, Text, View } from "nsh";
import { AlertDialog, Radio, RadioGroup } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { ConnectorAccount, ConnectorCatalog, ConnectorDetail, ConnectorField, ConnectorMethod, ConnectorService, ConnectorSignIn } from "../../../packages/protocol/src/api";
import { ServiceTile } from "./services";
import { api, get, openLink, teamPath } from "./session";
import { Blank, Chip, Cta, Field, Panel, panelHeight, Trouble, Waiting as Loading } from "./ui";

type Scope = "personal" | "team";
type Fault = "failed" | "rejected" | "expired";
/** A sign-in that is open in the browser. */
type Waiting = { connectionId: string; until: number };

const POLL_MS = 2_500;
/** A sign-in link of the connector service works this long. */
const SIGN_IN_MS = 10 * 60_000;
const METHODS: ConnectorMethod[] = ["oauth", "api_key", "custom"];
/** The field of an API key itself, beside the extra fields a service names. */
const KEY = "";

/** Whether the member has an account of this service. */
export const inUse = ({ accounts }: ConnectorService) => accounts.active + accounts.reconnecting + accounts.expired > 0;

/** The services Waka can work in, and the accounts this member can use. The server says what is connected. */
export function createConnectors() {
  const catalog = signal<ConnectorCatalog | null>(null);
  const failed = signal(false);
  /** The service whose sheet is open, and what the server says about it. */
  const open = signal<ConnectorService | null>(null);
  const detail = signal<ConnectorDetail | null>(null);
  /** The form for a new account, or for one to connect again. A service without accounts shows it at once. */
  const form = signal<{ account: ConnectorAccount | null } | null>(null);
  const picked = signal<ConnectorMethod | null>(null);
  const scope = signal<Scope>("personal");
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
    if (next) detail.set(next);
    else failed.set(true);
  }

  /** Puts the form away, with the secrets typed into it. */
  const clear = () => batch(() => { form.set(null); picked.set(null); scope.set("personal"); values.set({}); waiting.set(null); fault.set(null); });

  function show(service: ConnectorService | null) {
    const changed = open() !== null;
    batch(() => { clear(); detail.set(null); open.set(service); failed.set(false); });
    if (service) void loadDetail(service);
    else if (changed) void load();
  }

  const asked = () => form() ?? (detail()?.accounts.length === 0 ? { account: null } : null);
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

  /** Closes the sheet and shows the service among the member's own. */
  function connected(service: ConnectorService) {
    batch(() => { clear(); open.set(null); detail.set(null); joined.set(service.service); });
    Haptics.notification("success");
    void load();
  }

  /** Opens a service, and goes straight to its sign-in when that is all it takes. Whether the member can use it already. */
  async function start(service: ConnectorService) {
    batch(() => { clear(); joined.set(null); detail.set(null); open.set(service); failed.set(false); });
    await loadDetail(service);
    if (open() !== service) return false;
    if (detail()?.accounts.some(({ status }) => status === "active")) {
      open.set(null);
      return true;
    }
    if (methods().length === 1 && method() === "oauth") await connect();
    return false;
  }

  const connect = (account: ConnectorAccount | null = asked()?.account ?? null) => run(async () => {
    const service = open();
    const by = method();
    if (!service || !by) return "failed";
    const target = account ? { connectionId: account.id } : { scope: scope() };
    const { [KEY]: apiKey = "", ...extra } = values();
    const response = await api(await path(`/${service.service}/${by.replace("_", "-")}?from=app`), {
      method: "POST", body: { ...target, ...(by === "api_key" ? { apiKey: apiKey.trim(), extra } : by === "custom" ? { values: extra } : {}) },
    });
    const body = await response.json() as Partial<ConnectorSignIn> & { error?: string };
    if (open() !== service) return null;
    if (!response.ok) return body.error === "credential_rejected" ? "rejected" : "failed";
    if (by !== "oauth") {
      connected(service);
      return null;
    }
    if (!body.connectionId || !body.authorizationUrl?.startsWith("https://")) return "failed";
    waiting.set({ connectionId: body.connectionId, until: Date.now() + SIGN_IN_MS });
    void openUrl(body.authorizationUrl);
    return null;
  });

  /** A service with one way in, its own sign-in, needs no form. */
  function reconnect(account: ConnectorAccount) {
    clear();
    if (methods().length === 1 && method() === "oauth") return void connect(account);
    form.set({ account });
  }

  const disconnect = (account: ConnectorAccount) => run(async () => {
    const service = open();
    const { action } = await AlertDialog.show({
      title: t("apps.unlink_title", { app: account.label }), description: t("connectors.unlink_body"),
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "unlink", label: t("apps.unlink"), role: "destructive" }],
    });
    if (action !== "unlink" || !service) return null;
    const response = await api(await path(`/${service.service}/accounts/${account.id}`), { method: "DELETE" });
    if (!response.ok) return "failed";
    await loadDetail(service);
    return null;
  });

  /** Reading the accounts also makes the server ask whether the sign-in is done. */
  async function check(current: Waiting) {
    const service = open();
    const next = service && await readDetail(service).catch(() => null);
    if (!service || !next || waiting() !== current) return;
    const account = next.accounts.find((item) => item.id === current.connectionId);
    if (account?.status === "active") {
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

  return { catalog, failed, find, mine, others, open, detail, form, asked, picked, methods, method, fields, scope, values, ready, waiting, busy, fault, joined, load, loadDetail, show, start, clear, connect, reconnect, disconnect, watch };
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
    <View testID="account" class={`py-3.5 ${props.first ? "" : "border-t border-border"}`}>
      <Text class="text-base font-semibold leading-[22px] text-foreground">{props.account.label}</Text>
      <Text accessibilityLiveRegion="polite" class={`text-sm leading-5 ${props.account.status === "expired" ? "text-destructive" : "text-muted-foreground"}`}>{about()}</Text>
      <If when={props.account.canManage}>
        <View class="mt-2.5 flex-row flex-wrap gap-2">
          <If when={props.account.status === "expired"}><Chip solid label={t("connectors.reconnect")} about={props.account.label} disabled={busy()} onPress={() => reconnect(props.account)} /></If>
          <Chip label={t("apps.unlink")} about={props.account.label} disabled={busy()} onPress={() => void disconnect(props.account)} />
        </View>
      </If>
    </View>
  );
}

/** One of a few answers, side by side. */
function Choice<T extends string>(props: { label: string; options: { value: T; label: string }[]; value: T | undefined; onChange: (value: T) => void }) {
  return (
    <View class="gap-2">
      <Text class="text-sm font-medium text-foreground">{props.label}</Text>
      <RadioGroup accessibilityLabel={props.label} class="flex-row flex-wrap gap-2">
        <Each of={props.options} key={(option) => option.value}>
          {(option) => (
            <Radio
              checked={props.value === option().value}
              onChange={() => { Haptics.selection(); props.onChange(option().value); }}
              class="min-h-11 justify-center rounded-[14px] border border-border px-4 checked:border-primary checked:bg-primary focus-visible:ring-2 focus-visible:ring-link"
            >
              <Text class={`text-[15px] font-medium ${props.value === option().value ? "text-primary-foreground" : "text-foreground"}`}>{option().label}</Text>
            </Radio>
          )}
        </Each>
      </RadioGroup>
    </View>
  );
}

function ConnectForm(props: { state: ConnectorsState; detail: ConnectorDetail; account: ConnectorAccount | null }) {
  const { methods, method, picked, fields, values, scope, busy } = props.state;
  const label = (field: ConnectorField) => field.label ?? (field.key === KEY ? t("connectors.api_key") : field.key);
  return (
    <View testID="connect-form" class="gap-5 pt-3">
      <If when={methods().length > 1}>
        <Choice label={t("connectors.method")} options={methods().map((value) => ({ value, label: t(`connectors.${value}`) }))} value={method()} onChange={(next) => batch(() => { picked.set(next); values.set({}); })} />
      </If>
      <Each of={fields()} key={(field) => field.key}>
        {(field) => (
          <Field
            label={label(field())}
            note={field().description}
            secret={field().secret}
            disabled={busy()}
            value={values()[field().key] ?? ""}
            onChange={(value) => values.update((all) => ({ ...all, [field().key]: value }))}
          />
        )}
      </Each>
      <If when={props.detail.canManage && !props.account}>
        <Choice<Scope> label={t("connectors.scope")} options={[{ value: "personal", label: t("connectors.personal") }, { value: "team", label: t("connectors.team") }]} value={scope()} onChange={(next) => scope.set(next)} />
      </If>
    </View>
  );
}

/** One service over the page: its accounts, or what it takes to connect one. `onAsk` is for a service that someone else runs. */
export function ServicePanel(props: { state: ConnectorsState; onAsk?: () => void }) {
  const { state } = props;
  state.watch();
  /** Why nobody can connect here yet. */
  const blocked = (detail: ConnectorDetail) => {
    if (state.methods().length) return null;
    if (!detail.service.modes.includes("setup_required")) return t("connectors.unsupported");
    return t(detail.canManage ? "connectors.setup_admin" : "connectors.setup_member");
  };
  const label = () => {
    if (!state.asked()) return t("connectors.add");
    return state.method() === "oauth" ? t("connectors.continue", { name: state.open()?.displayName ?? "" }) : t("apps.connect");
  };
  return (
    <Panel
      open={state.open() !== null}
      title={state.open()?.displayName ?? ""}
      onBack={state.form() && state.detail()?.accounts.length ? state.clear : undefined}
      onClose={() => state.show(null)}
    >
      <Scroll style={{ maxHeight: panelHeight() }} contentClass="px-6 pb-2" keyboardShouldPersistTaps="handled">
        <If when={state.open()}>
          {(service) => (
            <View class="flex-row items-center gap-3.5 pb-1 pt-3">
              <ServiceTile service={service().service} size={48} url={service().iconUrl} name={service().displayName} />
              <Text class="shrink flex-1 text-pretty text-[15px] leading-[22px] text-muted-foreground">{service().description ?? service().displayName}</Text>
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
              <If when={blocked(detail())}>{(text) => <Text class="pt-3 text-pretty text-base leading-6 text-foreground">{text()}</Text>}</If>
              <If when={state.methods().length ? state.asked() : null}>{(form) => <ConnectForm state={state} detail={detail()} account={form().account} />}</If>
            </View>
          )}
        </If>
      </Scroll>
      <View class="gap-2 px-4 pt-3">
        <Trouble class="px-2" text={state.fault() && t(`connectors.fault_${state.fault()!}`)} />
        <If when={state.asked() && state.waiting()}><Text accessibilityLiveRegion="polite" class="px-2 text-sm leading-5 text-muted-foreground">{t("apps.in_browser")}</Text></If>
        <If when={state.detail() && state.methods().length}>
          <Cta
            look={state.asked() && !state.waiting() ? "solid" : "pale"}
            label={label()}
            disabled={state.busy() || (!!state.asked() && !state.ready())}
            onPress={() => state.asked() ? void state.connect() : state.form.set({ account: null })}
          />
        </If>
        <If when={state.detail()?.canManage && !state.methods().length && state.detail()?.service.modes.includes("setup_required")}>
          <Cta label={t("connectors.console")} onPress={() => openLink(`/connector/${state.open()?.service ?? ""}`)} />
        </If>
        <If when={state.detail() && !state.detail()?.accounts.length ? props.onAsk : null}>
          {(ask) => <Cta look="plain" label={t("connectors.someone_else")} onPress={() => { state.show(null); ask()(); }} />}
        </If>
      </View>
    </Panel>
  );
}
