import { batch, List, safeArea, Scroll, signal, Text, View, windowSize } from "nsh";
import { AlertDialog, Button, Menu, MenuItem } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { ConnectorService, CustomApiList, McpServerList, SignedInSites } from "../../../packages/protocol/src/api";
import { inUse, type ConnectorsState } from "./connectors";
import { ServiceTile } from "./services";
import { api, get, openLink, teamPath } from "./session";
import { android, Blank, Cta, Field, Icon, IconButton, menuBox, menuRow, Panel, RIPPLE, RoundBack, SearchField, Tile, topSpace, Trouble, Waiting, wide } from "./ui";

/** Tools come from the catalog. The other kinds are what a team or a member adds by hand. */
const KINDS = ["tools", "sites", "apis", "mcp"] as const;
type Kind = typeof KINDS[number];
/** How many of the catalog's first services stand apart as the popular ones. */
const POPULAR = 4;

/** Something of the member's or the team's that is not in the catalog. `remove` is its address, and what goes with it. */
type Added = { id: string; name: string; about: string; remove?: { path: string; text: string } };

const host = (url: string) => URL.canParse(url) ? new URL(url).hostname : url;

/** `none` says why there is nothing and no way to add something, when it is not that only admins may. */
type AddedList = { items: Added[]; canAdd: boolean; none?: string };
const READ: Record<Exclude<Kind, "tools">, () => Promise<AddedList>> = {
  sites: async () => {
    const { offered, available, signIns } = await get<SignedInSites>(await teamPath("browser-sign-ins"));
    return { canAdd: available, none: t(offered ? "tools.sites_off" : "tools.sites_none"), items: signIns.map(({ id, site }) => ({ id, name: site, about: t("tools.site_about"), remove: { path: `browser-sign-ins/${id}`, text: t("tools.sites_remove") } })) };
  },
  // A key reaches the team's API with settings that need the console, which also takes one away.
  apis: async () => {
    const { canManage, apis } = await get<CustomApiList>(await teamPath("custom-apis"));
    return { canAdd: canManage, items: apis.map(({ id, name, baseUrl }) => ({ id, name, about: host(baseUrl) })) };
  },
  mcp: async () => {
    const { canManage, servers } = await get<McpServerList>(await teamPath("mcp-servers"));
    return {
      canAdd: canManage,
      items: servers.map(({ id, name, url, auth }) => ({ id, name, about: auth.authorized === false ? t("tools.mcp_sign_in") : host(url), ...(canManage && { remove: { path: `mcp-servers/${id}`, text: t("tools.mcp_remove") } }) })),
    };
  },
};

function KindMenu(props: { kind: Kind; onChange: (kind: Kind) => void }) {
  return (
    <Menu
      presentation="popover"
      align={android() ? "start" : "center"}
      popupClass={menuBox()}
      trigger={
        <View role="button" class="min-h-11 flex-row items-center gap-1.5 rounded-xl px-3 active:opacity-60">
          <Text role="header" class={`font-semibold text-foreground ${android() ? "text-xl" : "text-lg"}`}>{t(`tools.${props.kind}`)}</Text>
          <Icon name="chevronDown" size={18} class="tint-muted-foreground" />
        </View>
      }
    >
      <Each of={KINDS}>
        {(kind) => (
          <MenuItem role="menuitemradio" checked={kind() === props.kind} onSelect={() => props.onChange(kind())} class={menuRow()}>
            <View class="w-5"><If when={kind() === props.kind}><Icon name="check" size={18} class="tint-foreground" /></If></View>
            <Text class="text-[17px] text-foreground">{t(`tools.${kind()}`)}</Text>
          </MenuItem>
        )}
      </Each>
    </Menu>
  );
}

function ServiceRow(props: { service: ConnectorService; onPress: () => void }) {
  const mine = () => inUse(props.service);
  const about = () => {
    if (!mine()) return { text: props.service.description, look: "text-muted-foreground" };
    const { active, expired } = props.service.accounts;
    return !active && expired ? { text: t("connectors.expired"), look: "text-destructive" } : { text: t("apps.connected"), look: "text-muted-foreground" };
  };
  return (
    <Button testID={`service-${props.service.service}`} onPress={props.onPress} android={RIPPLE} class="min-h-[70px] flex-row items-center gap-4 rounded-2xl px-1 py-2 active:opacity-60 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link">
      <ServiceTile service={props.service.service} size={48} url={props.service.iconUrl} name={props.service.displayName} />
      <View class="shrink flex-1">
        <Text class="truncate text-[17px] font-medium leading-[22px] text-foreground">{props.service.displayName}</Text>
        <If when={about().text}>{(text) => <Text class={`line-clamp-1 text-sm leading-5 ${about().look}`}>{text()}</Text>}</If>
      </View>
      <Icon name={mine() ? "chevronRight" : "plus"} size={mine() ? 18 : 22} class={mine() ? "tint-muted-foreground" : "tint-foreground"} />
    </Button>
  );
}

const Heading = (props: { text: string }) => <Text role="header" class="px-1 pb-2 pt-6 text-[15px] font-semibold leading-5 text-muted-foreground">{props.text}</Text>;

/** The logos of what is connected. A press opens one, and the line above them all. */
function Connected(props: { of: ConnectorService[]; onOpen: (service: ConnectorService) => void; onAll: () => void }) {
  /** As many as fit beside the number of the others. */
  const fits = () => Math.max(3, Math.floor(((wide() ? 640 : windowSize().width) - 40 + 11) / 59));
  const shown = () => props.of.length > fits() ? props.of.slice(0, fits() - 1) : props.of;
  return (
    <View>
      <Button onPress={props.onAll} android={RIPPLE} class="min-h-11 flex-row items-center gap-1 self-start rounded-lg px-1 active:opacity-60 focus-visible:ring-2 focus-visible:ring-link">
        <Text class="text-[15px] font-semibold text-muted-foreground">{t("apps.connected")}</Text>
        <Icon name="chevronRight" size={18} class="tint-muted-foreground" />
      </Button>
      <View class="flex-row gap-[11px] px-1">
        <Each of={shown()} key={(service) => service.service}>
          {(service) => (
            <Button accessibilityLabel={service().displayName} onPress={() => props.onOpen(service())} android={RIPPLE} class="rounded-[13px] active:opacity-60 focus-visible:ring-2 focus-visible:ring-link">
              <ServiceTile service={service().service} size={48} url={service().iconUrl} name={service().displayName} />
              <If when={!service().accounts.active && service().accounts.expired}><View class="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full border-2 border-background bg-destructive" /></If>
            </Button>
          )}
        </Each>
        <If when={shown().length < props.of.length}>
          <Button onPress={props.onAll} android={RIPPLE} class="rounded-[13px] active:opacity-60 focus-visible:ring-2 focus-visible:ring-link">
            <Tile size={48} class="bg-accent"><Text class="text-[15px] font-semibold text-muted-foreground">{`+${props.of.length - shown().length}`}</Text></Tile>
          </Button>
        </If>
      </View>
    </View>
  );
}

function Catalog(props: { state: ConnectorsState; query: string; foot: number }) {
  const { state } = props;
  /** Everything that is connected, in rows. */
  const all = signal(false);
  type Entry = { id: string; heading?: string; service?: ConnectorService };
  const rows = (services: ConnectorService[]): Entry[] => services.map((service) => ({ id: service.service, service }));
  const part = (id: string, heading: string, services: ConnectorService[]): Entry[] => services.length ? [{ id, heading }, ...rows(services)] : [];
  const entries = (): Entry[] => {
    const needle = props.query.trim().toLowerCase();
    if (needle) return rows([...state.mine(), ...state.others()].filter((item) => [item.service, item.displayName, ...item.searchAliases].join(" ").toLowerCase().includes(needle)));
    const others = state.others();
    return [...(all() ? rows(state.mine()) : []), ...part(":popular", t("tools.popular"), others.slice(0, POPULAR)), ...part(":more", t("tools.more"), others.slice(POPULAR))];
  };
  return (
    <List
      each={entries()}
      keyExtractor={(entry) => entry.id}
      estimatedItemSize={70}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      class="flex-1"
      contentStyle={{ paddingHorizontal: 20, paddingBottom: props.foot }}
      header={<If when={!props.query.trim() && state.mine().length}><Connected of={state.mine()} onOpen={state.show} onAll={() => all.update((shown) => !shown)} /></If>}
      empty={<Blank text={t("connectors.no_match")} />}
    >
      {(entry) => <If when={entry().service} else={<Heading text={entry().heading ?? ""} />}>{(service) => <ServiceRow service={service()} onPress={() => state.show(service())} />}</If>}
    </List>
  );
}

/** One kind of what was added by hand, and the way to add another. */
function Others(props: { kind: Exclude<Kind, "tools">; query: string; foot: number; onAsk: (text: string) => void }) {
  const list = signal<AddedList | null>(null);
  const failed = signal(false);
  const adding = signal(false);
  const name = signal("");
  const address = signal("");
  const busy = signal(false);
  const refused = signal(false);

  async function load() {
    failed.set(false);
    const next = await READ[props.kind]().catch(() => null);
    if (next) list.set(next);
    else failed.set(true);
  }
  void load();

  const found = () => list()?.items.filter((item) => `${item.name} ${item.about}`.toLowerCase().includes(props.query.trim().toLowerCase())) ?? [];

  async function remove({ name, remove: gone }: Added) {
    if (!gone) return;
    const { action } = await AlertDialog.show({
      title: t("tools.remove_title", { name }), description: gone.text,
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "remove", label: t("tools.remove"), role: "destructive" }],
    });
    if (action !== "remove") return;
    const response = await teamPath(gone.path).then((path) => api(path, { method: "DELETE" })).catch(() => null);
    if (!response?.ok) Haptics.notification("error");
    await load();
  }

  function add() {
    if (props.kind === "sites") return props.onAsk(t("tools.sites_ask"));
    if (props.kind === "apis") return openLink("/connector?tab=mcp");
    batch(() => { name.set(""); address.set(""); refused.set(false); adding.set(true); });
  }

  const url = () => /^https?:\/\//.test(address().trim()) ? address().trim() : `https://${address().trim()}`;
  const ready = () => Boolean(name().trim()) && URL.canParse(url()) && url().includes(".");
  async function save() {
    if (!ready() || busy()) return;
    busy.set(true);
    refused.set(false);
    const response = await teamPath("mcp-servers").then((path) => api(path, { method: "POST", body: { name: name().trim(), url: url() } })).catch(() => null);
    busy.set(false);
    Haptics.notification(response?.ok ? "success" : "error");
    if (!response?.ok) return refused.set(true);
    adding.set(false);
    await load();
  }

  return (
    <Scroll class="flex-1" contentStyle={{ paddingHorizontal: 20, paddingBottom: props.foot }} keyboardShouldPersistTaps="handled">
      <If when={failed()}><Blank text={t("common.load_failed")} onRetry={() => void load()} /></If>
      <If when={list()} else={<If when={!failed()}><Waiting class="py-6" /></If>}>
        <If when={found().length}>
          <Heading text={t("apps.connected")} />
          <Each of={found()} key={(item) => item.id}>
            {(item) => (
              <View class="min-h-[70px] flex-row items-center gap-4 px-1 py-2">
                <Tile size={48} class="border border-border bg-card"><Text maxFontSizeMultiplier={1} class="text-lg font-semibold text-foreground">{item().name.slice(0, 1).toUpperCase()}</Text></Tile>
                <View class="shrink flex-1">
                  <Text class="truncate text-[17px] font-medium leading-[22px] text-foreground">{item().name}</Text>
                  <Text class="line-clamp-1 text-sm leading-5 text-muted-foreground">{item().about}</Text>
                </View>
                <If when={item().remove}><IconButton icon="x" size={18} tint="tint-muted-foreground" label={`${t("tools.remove")} ${item().name}`} onPress={() => void remove(item())} /></If>
              </View>
            )}
          </Each>
        </If>
        <If when={list()?.canAdd} else={<If when={!found().length}><Blank text={list()?.none ?? t("tools.admin_adds")} /></If>}>
          <Heading text={t("tools.not_connected")} />
          <Button onPress={add} android={RIPPLE} class="min-h-[70px] flex-row items-center gap-4 rounded-2xl px-1 py-2 active:opacity-60 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link">
            <Tile size={48} class="bg-pale"><Icon name="plus" size={22} class="tint-link" /></Tile>
            <View class="shrink flex-1">
              <Text class="text-[17px] font-medium leading-[22px] text-foreground">{t(`tools.${props.kind}_add`)}</Text>
              <Text class="text-sm leading-5 text-muted-foreground">{t(`tools.${props.kind}_about`)}</Text>
            </View>
          </Button>
        </If>
      </If>
      <Panel open={adding()} title={t("tools.mcp_add")} onClose={() => adding.set(false)}>
        <View class="gap-4 px-6 pt-4">
          <Field label={t("tools.name")} value={name()} onChange={name.set} disabled={busy()} />
          <Field label={t("tools.address")} placeholder="https://mcp.example.com" value={address()} onChange={address.set} disabled={busy()} onSubmit={() => void save()} />
          <Trouble text={refused() && t("tools.mcp_refused")} />
        </View>
        <View class="px-4 pt-4"><Cta label={t("apps.connect")} disabled={busy() || !ready()} onPress={() => void save()} /></View>
      </Panel>
    </Scroll>
  );
}

/** What Waka can work in: the services of the catalog, and what the team added by hand. A press on the title changes the kind. */
export function ToolsPage(props: { state: ConnectorsState; onBack?: () => void; onAsk: (text: string) => void }) {
  const { state } = props;
  const kind = signal<Kind>("tools");
  const query = signal("");
  /** The search floats over the end of the list, and on Android stands over its beginning. */
  const foot = () => (android() ? 8 : 50 + 24) + Math.max(safeArea().bottom, 16);
  const search = (look: string) => <SearchField testID="tool-search" label={t("tools.search")} value={query()} onChange={query.set} class={`rounded-full ${look}`} />;
  void state.load();
  return (
    <View testID="tools" class="flex-1 bg-background pb-[env(keyboard-inset-height)]" style={{ paddingTop: topSpace() }}>
      <View class="w-full max-w-[760px] self-center px-4">
        <View class={`h-[47px] justify-center ${android() ? "items-start pl-[37px]" : "items-center"}`}><KindMenu kind={kind()} onChange={(next) => batch(() => { kind.set(next); query.set(""); })} /></View>
        <If when={props.onBack}>{(back) => <View class="absolute left-4 top-0"><RoundBack onPress={() => back()()} /></View>}</If>
        <If when={android()}><View class="pt-2">{search("h-[52px] border-0 bg-bubble")}</View></If>
      </View>
      <View class="w-full max-w-[760px] flex-1 self-center pt-2">
        <If when={kind() === "tools"} else={<Each of={[kind() as Exclude<Kind, "tools">]} key={(only) => only}>{(only) => <Others kind={only()} query={query()} foot={foot()} onAsk={props.onAsk} />}</Each>}>
          <If when={state.catalog()} else={<If when={state.failed() && !state.open()} else={<Waiting class="px-5 py-8" />}><Blank text={t("common.load_failed")} onRetry={() => void state.load()} /></If>}>
            {(catalog) => <If when={catalog().runtime === "ready"} else={<Blank text={t("connectors.none")} />}><Catalog state={state} query={query()} foot={foot()} /></If>}
          </If>
        </If>
        <If when={!android()}>
          <View class="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-background from-65% to-background/0" style={{ height: foot() }} />
          <View class="absolute inset-x-5" style={{ bottom: Math.max(safeArea().bottom, 16) }}>{search("h-[50px] shadow-lg shadow-black/10")}</View>
        </If>
      </View>
    </View>
  );
}
