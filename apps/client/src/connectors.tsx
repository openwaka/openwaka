import { batch, cleanup, effect, Image, lifecycle, List, openUrl, Scroll, signal, Text, View } from "nsh";
import { AlertDialog, Button, Input, Radio, RadioGroup } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { api, get, openLink } from "./session";
import { Blank, Chip, Cta, Icon } from "./ui";
import type { Workspace } from "./workspace";

type Service = {
  service: string; displayName: string; iconUrl: string | null; description: string | null; searchAliases: string[];
  accounts: { active: number; reconnecting: number; expired: number };
};
type Catalog = { runtime: "ready" | "unconfigured"; canManage: boolean; services: Service[] };
type Method = "oauth" | "api_key" | "custom";
type Field = { key: string; label: string | null; required: boolean; secret: boolean; description?: string | null };
type Account = {
  id: string; label: string; accessScope: "personal" | "team" | "shared"; sharedBy: { name: string } | null;
  canManage: boolean; status: "active" | "reconnecting" | "expired";
};
type Detail = {
  canManage: boolean;
  accounts: Account[];
  service: {
    displayName: string; modes: (Method | "setup_required" | "unavailable")[];
    apiKeyLabel: string | null; apiKeyDescription?: string | null; apiKeyFields: Field[]; customFields: Field[];
  };
};
type Scope = "personal" | "team";
type Fault = "failed" | "rejected" | "expired";
/** A sign-in that is open in the browser. */
type Waiting = { connectionId: string; until: number };

const POLL_MS = 2_500;
/** A sign-in link of the connector service works this long. */
const SIGN_IN_MS = 10 * 60_000;
const METHODS: Method[] = ["oauth", "api_key", "custom"];
/** The field of an API key itself, beside the extra fields a service names. */
const KEY = "";

/** The services Waka can work in, and the accounts this member can use. The server says what is connected. */
export function createConnectors(work: Workspace) {
  const catalog = signal<Catalog | null>(null);
  const failed = signal(false);
  const query = signal("");
  /** The service whose page is open, and what the server says about it. */
  const open = signal<Service | null>(null);
  const detail = signal<Detail | null>(null);
  /** The form for a new account, or for one to connect again. A service without accounts shows it at once. */
  const form = signal<{ account: Account | null } | null>(null);
  const picked = signal<Method | null>(null);
  const scope = signal<Scope>("personal");
  const values = signal<Record<string, string>>({});
  const waiting = signal<Waiting | null>(null);
  const busy = signal(false);
  const fault = signal<Fault | null>(null);

  const path = async (rest = "") => `/api/orgs/${await work.loadTeam()}/connectors${rest}`;
  const readDetail = async (service: Service) => get<Detail>(await path(`/${service.service}/accounts`));

  async function load() {
    failed.set(false);
    try {
      catalog.set(await get<Catalog>(await path()));
    } catch {
      failed.set(true);
    }
  }

  async function loadDetail(service: Service) {
    failed.set(false);
    const next = await readDetail(service).catch(() => null);
    if (open() !== service) return;
    if (next) detail.set(next);
    else failed.set(true);
  }

  /** Puts the form away, with the secrets typed into it. */
  const clear = () => batch(() => { form.set(null); picked.set(null); scope.set("personal"); values.set({}); waiting.set(null); fault.set(null); });

  function show(service: Service | null) {
    const changed = open() !== null;
    batch(() => { clear(); detail.set(null); open.set(service); failed.set(false); });
    if (service) void loadDetail(service);
    else if (changed) void load();
  }

  const asked = () => form() ?? (detail()?.accounts.length === 0 ? { account: null } : null);
  const methods = () => METHODS.filter((method) => detail()?.service.modes.includes(method));
  const method = () => picked() ?? methods()[0];
  const fields = (): Field[] => {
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

  function connected(service: Service) {
    clear();
    Haptics.notification("success");
    void loadDetail(service);
  }

  const connect = (account: Account | null = asked()?.account ?? null) => run(async () => {
    const service = open();
    const by = method();
    if (!service || !by) return "failed";
    const target = account ? { connectionId: account.id } : { scope: scope() };
    const { [KEY]: apiKey = "", ...extra } = values();
    const response = await api(await path(`/${service.service}/${by.replace("_", "-")}?from=app`), {
      method: "POST", body: { ...target, ...(by === "api_key" ? { apiKey: apiKey.trim(), extra } : by === "custom" ? { values: extra } : {}) },
    });
    const body = await response.json() as { error?: string; authorizationUrl?: string; connectionId?: string };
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
  function reconnect(account: Account) {
    clear();
    if (methods().length === 1 && method() === "oauth") return void connect(account);
    form.set({ account });
  }

  const disconnect = (account: Account) => run(async () => {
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

  return { catalog, failed, query, open, detail, form, asked, picked, methods, method, fields, scope, values, ready, waiting, busy, fault, load, loadDetail, show, clear, connect, reconnect, disconnect, watch };
}

export type ConnectorsState = ReturnType<typeof createConnectors>;

/** A service's logo on white, as most are drawn for it. Its letter stands there until the logo has loaded, or for good when there is none. */
function Logo(props: { service: Service; size: number }) {
  const loaded = signal<string | null>(null);
  const url = () => props.service.iconUrl;
  return (
    <View accessibilityElementsHidden class="items-center justify-center overflow-hidden rounded-[12px] border border-border bg-white" style={{ width: props.size, height: props.size }}>
      <If when={!url() || loaded() !== url()}>
        <Text maxFontSizeMultiplier={1} class="absolute text-base font-semibold text-[#5e5e5e]">{props.service.displayName.slice(0, 1).toUpperCase()}</Text>
      </If>
      <If when={url()}>
        {(src) => <Image src={src()} class="object-contain" style={{ width: props.size * 0.62, height: props.size * 0.62 }} onLoad={() => loaded.set(src())} />}
      </If>
    </View>
  );
}

const inUse = ({ accounts }: Service) => accounts.active + accounts.reconnecting + accounts.expired > 0;

function ServiceRow(props: { service: Service; onPress: () => void }) {
  const accounts = () => props.service.accounts;
  return (
    <Button testID={`service-${props.service.service}`} onPress={props.onPress} class="mx-2 min-h-[68px] flex-row items-center gap-3 rounded-2xl px-4 py-2 active:bg-accent hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-link">
      <Logo service={props.service} size={40} />
      <View class="shrink flex-1">
        <Text class="text-base font-semibold leading-[22px] text-foreground">{props.service.displayName}</Text>
        <If when={props.service.description}>{(text) => <Text class="line-clamp-1 text-sm leading-5 text-muted-foreground">{text()}</Text>}</If>
      </View>
      <If when={accounts().active} else={<If when={accounts().expired}><Text class="text-sm font-medium text-destructive">{t("connectors.expired")}</Text></If>}>
        <Text class="text-sm text-muted-foreground">{t("apps.connected")}</Text>
      </If>
    </Button>
  );
}

function CatalogList(props: { state: ConnectorsState; catalog: Catalog }) {
  const { query, show } = props.state;
  /** What is connected comes first, then the server's order, the most used first. */
  const found = () => {
    const needle = query().trim().toLowerCase();
    const services = props.catalog.services.filter((item) => !needle || [item.service, item.displayName, ...item.searchAliases].join(" ").toLowerCase().includes(needle));
    return [...services.filter(inUse), ...services.filter((item) => !inUse(item))];
  };
  return (
    <View class="flex-1">
      <View class="px-6 pb-2 pt-1">
        <Input
          testID="connector-search"
          accessibilityLabel={t("connectors.search")}
          placeholder={t("connectors.search")}
          autoCapitalize="none"
          autoCorrect={false}
          value={query()}
          onChange={({ value }) => query.set(value)}
          class="min-h-11 rounded-full bg-muted px-5 text-base text-foreground caret-link placeholder:text-muted-foreground"
        />
      </View>
      <List
        each={found()}
        keyExtractor={(item) => item.service}
        estimatedItemSize={68}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        class="flex-1"
        contentClass="pb-6"
        empty={<Blank text={t("connectors.no_match")} />}
        footer={<If when={props.catalog.canManage}><View class="items-center pt-4"><Chip label={t("connectors.more")} onPress={() => openLink("/connector?tab=mcp")} /></View></If>}
      >
        {(item) => <ServiceRow service={item()} onPress={() => show(item())} />}
      </List>
    </View>
  );
}

function AccountRow(props: { state: ConnectorsState; account: Account; first: boolean }) {
  const { busy, waiting, reconnect, disconnect } = props.state;
  const about = () => {
    const { status, sharedBy, accessScope } = props.account;
    if (waiting()?.connectionId === props.account.id) return t("apps.in_browser");
    if (status !== "active") return t(status === "expired" ? "connectors.expired" : "connectors.reconnecting");
    return sharedBy ? t("connectors.shared_by", { name: sharedBy.name }) : t(`connectors.${accessScope}`);
  };
  return (
    <View testID="account" class={`py-4 ${props.first ? "" : "border-t border-border"}`}>
      <Text class="text-base font-semibold leading-[22px] text-foreground">{props.account.label}</Text>
      <Text accessibilityLiveRegion="polite" class={`text-sm leading-5 ${props.account.status === "expired" ? "text-destructive" : "text-muted-foreground"}`}>{about()}</Text>
      <If when={props.account.canManage}>
        <View class="mt-3 flex-row flex-wrap gap-2">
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
              class="min-h-11 justify-center rounded-full border border-border px-4 checked:border-primary checked:bg-primary focus-visible:ring-2 focus-visible:ring-link"
            >
              <Text class={`text-[15px] font-medium ${props.value === option().value ? "text-primary-foreground" : "text-foreground"}`}>{option().label}</Text>
            </Radio>
          )}
        </Each>
      </RadioGroup>
    </View>
  );
}

function ConnectForm(props: { state: ConnectorsState; detail: Detail; account: Account | null }) {
  const { methods, method, picked, fields, values, scope, busy } = props.state;
  const label = (field: Field) => field.label ?? (field.key === KEY ? t("connectors.api_key") : field.key);
  return (
    <View testID="connect-form" class="gap-5 pt-4">
      <If when={methods().length > 1}>
        <Choice label={t("connectors.method")} options={methods().map((value) => ({ value, label: t(`connectors.${value}`) }))} value={method()} onChange={(next) => batch(() => { picked.set(next); values.set({}); })} />
      </If>
      <Each of={fields()} key={(field) => field.key}>
        {(field) => (
          <View class="gap-2">
            <Text class="text-sm font-medium text-foreground">{label(field())}</Text>
            <Input
              accessibilityLabel={label(field())}
              masked={field().secret}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              disabled={busy()}
              value={values()[field().key] ?? ""}
              onChange={({ value }) => values.update((all) => ({ ...all, [field().key]: value }))}
              class="min-h-12 rounded-2xl bg-muted px-4 text-base text-foreground caret-link"
            />
            <If when={field().description}>{(text) => <Text class="text-sm leading-5 text-muted-foreground">{text()}</Text>}</If>
          </View>
        )}
      </Each>
      <If when={props.detail.canManage && !props.account}>
        <Choice<Scope> label={t("connectors.scope")} options={[{ value: "personal", label: t("connectors.personal") }, { value: "team", label: t("connectors.team") }]} value={scope()} onChange={(next) => scope.set(next)} />
      </If>
    </View>
  );
}

function ServicePage(props: { state: ConnectorsState; service: Service }) {
  const { state } = props;
  /** Why nobody can connect here yet. */
  const blocked = (detail: Detail) => {
    if (state.methods().length) return null;
    if (!detail.service.modes.includes("setup_required")) return t("connectors.unsupported");
    return t(detail.canManage ? "connectors.setup_admin" : "connectors.setup_member");
  };
  return (
    <Scroll class="flex-1" contentClass="px-6 pb-6" keyboardShouldPersistTaps="handled">
      <View class="flex-row items-center gap-4 pb-2 pt-1">
        <Logo service={props.service} size={52} />
        <Text class="shrink flex-1 text-[15px] leading-[22px] text-muted-foreground">{props.service.description ?? props.service.displayName}</Text>
      </View>
      <If when={state.failed()}><Blank text={t("common.load_failed")} onRetry={() => void state.loadDetail(props.service)} /></If>
      <If when={state.detail()} else={<If when={!state.failed()}><View class="gap-5 pt-6"><View class="h-4 w-40 rounded-full bg-muted" /><View class="h-4 w-56 rounded-full bg-muted" /></View></If>}>
        {(detail) => (
          <View>
            <If when={!state.form()}>
              <Each of={detail().accounts} key={(account) => account.id}>
                {(account, index) => <AccountRow state={state} account={account()} first={!index()} />}
              </Each>
            </If>
            <If when={blocked(detail())}>
              {(text) => (
                <View class="gap-3 pt-4">
                  <Text class="text-base leading-6 text-foreground">{text()}</Text>
                  <If when={detail().canManage && detail().service.modes.includes("setup_required")}>
                    <View class="flex-row"><Chip label={t("connectors.console")} onPress={() => openLink(`/connector/${props.service.service}`)} /></View>
                  </If>
                </View>
              )}
            </If>
            <If when={state.methods().length ? state.asked() : null}>{(form) => <ConnectForm state={state} detail={detail()} account={form().account} />}</If>
          </View>
        )}
      </If>
    </Scroll>
  );
}

/** The page's name and the way back from a service, or from the form over its accounts. */
export function connectorsHead(state: ConnectorsState) {
  const service = state.open();
  if (!service) return { title: t("connectors.title") };
  return { title: service.displayName, onBack: () => state.form() ? state.clear() : state.show(null) };
}

/** The foot of a service's page: the one way on. A sheet shows its foot at every height. */
export function ConnectorAction(props: { state: ConnectorsState }) {
  const { state } = props;
  const label = () => {
    if (!state.asked()) return t("connectors.add");
    return state.method() === "oauth" ? t("connectors.continue", { name: state.open()?.displayName ?? "" }) : t("apps.connect");
  };
  return (
    <If when={state.open() && state.detail() && state.methods().length}>
      <View class="gap-2">
        <If when={state.fault()}>{(fault) => <Text role="alert" class="px-2 text-sm leading-5 text-destructive">{t(`connectors.fault_${fault()}`)}</Text>}</If>
        <If when={state.asked() && state.waiting()}><Text accessibilityLiveRegion="polite" class="px-2 text-sm leading-5 text-muted-foreground">{t("apps.in_browser")}</Text></If>
        <Cta
          look={state.asked() && !state.waiting() ? "solid" : "quiet"}
          label={label()}
          disabled={state.busy() || (!!state.asked() && !state.ready())}
          onPress={() => state.asked() ? void state.connect() : state.form.set({ account: null })}
        />
      </View>
    </If>
  );
}

export function Connectors(props: { state: ConnectorsState }) {
  const { state } = props;
  state.watch();
  // Leaving the page forgets what was typed into it.
  cleanup(() => batch(() => { state.clear(); state.open.set(null); state.detail.set(null); state.query.set(""); }));
  return (
    <If
      when={state.open()}
      else={
        <If
          when={state.catalog()}
          else={
            <If when={state.failed()} else={<View class="gap-5 px-6 pt-6"><View class="h-4 w-40 rounded-full bg-muted" /><View class="h-4 w-56 rounded-full bg-muted" /></View>}>
              <Blank text={t("common.load_failed")} onRetry={() => void state.load()} />
            </If>
          }
        >
          {(catalog) => <If when={catalog().runtime === "ready"} else={<Blank text={t("connectors.none")} />}><CatalogList state={state} catalog={catalog()} /></If>}
        </If>
      }
    >
      {(service) => <ServicePage state={state} service={service()} />}
    </If>
  );
}
