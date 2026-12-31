import { batch, cleanup, effect, List, safeArea, Scroll, signal, Text, View, windowSize, type JSX, type Signal } from "nsh";
import { Button, Menu, MenuItem } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Button as Do, Select, Skeleton } from "nsh-ui";

import type { ConnectorCounts, ConnectorService, CustomApiList, McpServerList, SignedInSites } from "../../../packages/protocol/src/api";
import { createAsked } from "./ask-colleague";
import { confirm } from "./confirm";
import { inUse, type ConnectorsState } from "./connectors";
import type { Jobs, OpenJob } from "./jobs";
import { NotListed, type MayAdd } from "./not-listed";
import { noteOn } from "./notes";
import { edge, FormPanel, inset, named, Nothing, roomy, small, Views } from "./places-ui";
import { createPull } from "./pull";
import { ServicePage } from "./service-page";
import { Logo, ServiceTile } from "./services";
import { api, get, teamPath } from "./session";
import { android, Blank, Chip, Cta, dense, Field, Filters, Icon, IconButton, menuBox, menuRow, onOpening, Page, pageWidth, Panel, RIPPLE, RoundBack, SearchField, SectionTitle, TextButton, Tile, topSpace, Trouble, Waiting, wide, type Back } from "./ui";

/** Tools come from the catalog. The other kinds are what a team or a member adds by hand. */
const KINDS = ["tools", "sites", "apis", "mcp"] as const;
type Kind = typeof KINDS[number];
/** How many of the catalog's first services stand apart as the popular ones. */
const POPULAR = 4;

/** Something of the member's or the team's that is not in the catalog. `remove` is its address, and what goes with it. */
type Added = { id: string; name: string; about: string; remove?: { path: string; text: string } };

const host = (url: string) => URL.canParse(url) ? new URL(url).hostname : url;

/** `none` says why there is nothing and no way to add something, when it is not that only admins may. */
type AddedList = { items: Added[]; canAdd: boolean; none?: string; offered?: boolean };
const READ: Record<Exclude<Kind, "tools">, () => Promise<AddedList>> = {
  sites: async () => {
    const { offered, available, signIns } = await get<SignedInSites>(await teamPath("browser-sign-ins"));
    return { canAdd: available, offered, none: t(offered ? "tools.sites_off" : "tools.sites_none"), items: signIns.map(({ id, site }) => ({ id, name: site, about: t("tools.site_about"), remove: { path: `browser-sign-ins/${id}`, text: t("tools.sites_remove") } })) };
  },
  apis: async () => {
    const { canManage, apis } = await get<CustomApiList>(await teamPath("custom-apis"));
    return { canAdd: canManage, items: apis.map(({ id, name, baseUrl }) => ({ id, name, about: host(baseUrl), ...(canManage && { remove: { path: `custom-apis/${id}`, text: t("tools.mcp_remove") } }) })) };
  },
  mcp: async () => {
    const { canManage, servers } = await get<McpServerList>(await teamPath("mcp-servers"));
    return {
      canAdd: canManage,
      items: servers.map(({ id, name, url, auth }) => ({ id, name, about: auth.authorized === false ? t("tools.mcp_sign_in") : host(url), ...(canManage && { remove: { path: `mcp-servers/${id}`, text: t("tools.mcp_remove") } }) })),
    };
  },
};

/** What this member may add by hand, as far as the server said. */
const mayAdd = (lists: Partial<Record<Exclude<Kind, "tools">, AddedList | null>>): MayAdd =>
  ({ sites: lists.sites?.offered ? lists.sites.canAdd : null, keys: lists.apis?.canAdd ?? false, mcp: lists.mcp?.canAdd ?? false });

/** The name of the page, which is also the choice of what it lists. */
function KindMenu(props: { kind: Kind; onChange: (kind: Kind) => void }) {
  return (
    <Menu
      presentation="popover"
      align={android() ? "start" : "center"}
      popupClass={menuBox()}
      trigger={
        <View role="button" class={`${android() ? "min-h-12" : "min-h-11"} flex-row items-center gap-1.5 rounded-xl px-3 active:opacity-60`}>
          <Text role="header" class={`shrink font-semibold text-foreground ${android() ? "text-xl" : "text-lg"}`}>{t(`tools.${props.kind}`)}</Text>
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

function ServiceRow(props: { service: ConnectorService; asked: boolean; onPress: () => void }) {
  const mine = () => inUse(props.service);
  const about = () => {
    if (!mine()) return { text: props.asked ? t("ask.asked") : props.service.description, look: "text-muted-foreground" };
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

/** The logos of what is connected. A press opens one, and the line above them all, in rows that take the place of the logos. */
function Connected(props: { of: ConnectorService[]; expanded: boolean; onOpen: (service: ConnectorService) => void; onAll: () => void }) {
  /** As many as fit beside the number of the others. */
  const fits = () => Math.max(3, Math.floor(((wide() ? 640 : windowSize().width) - 40 + 11) / 59));
  const shown = () => props.of.length > fits() ? props.of.slice(0, fits() - 1) : props.of;
  return (
    <View>
      <Button expanded={props.expanded} onPress={props.onAll} android={RIPPLE} class="min-h-11 flex-row items-center gap-1 self-start rounded-lg px-1 active:opacity-60 focus-visible:ring-2 focus-visible:ring-link">
        <Text class="text-[15px] font-semibold text-muted-foreground">{t("apps.connected")}</Text>
        <Icon name={props.expanded ? "chevronDown" : "chevronRight"} size={18} class="tint-muted-foreground" />
      </Button>
      <If when={!props.expanded}>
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
      </If>
    </View>
  );
}

function Catalog(props: { state: ConnectorsState; asked: string[]; query: string; foot: number; onOther: () => void }) {
  const { state } = props;
  /** Everything that is connected, in rows. */
  const all = signal(false);
  const pull = createPull(state.load, () => state.failed() && Boolean(state.catalog()));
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
    <>
      {pull.sign()}
      <List
        each={entries()}
        keyExtractor={(entry) => entry.id}
        estimatedItemSize={70}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        class="flex-1"
        contentStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: props.foot }}
        refreshing={pull.busy()}
        onRefresh={pull.start}
        pullValue={pull.pulled}
        refreshIndicator={pull.room}
        header={<If when={!props.query.trim() && state.mine().length}><Connected of={state.mine()} expanded={all()} onOpen={state.show} onAll={() => all.update((shown) => !shown)} /></If>}
        empty={
          <If when={props.query.trim()} else={<Blank text={t("connectors.no_match")} />}>
            {(name) => (
              <View class="items-center gap-2 px-4 pt-14">
                <Text class="text-pretty text-center text-base leading-6 text-muted-foreground">{t("tools.no_match", { name: name() })}</Text>
                <Chip label={t("tools.other_way")} onPress={props.onOther} />
              </View>
            )}
          </If>
        }
      >
        {(entry) => <If when={entry().service} else={<Heading text={entry().heading ?? ""} />}>{(service) => <ServiceRow service={service()} asked={props.asked.includes(service().service)} onPress={() => state.show(service())} />}</If>}
      </List>
    </>
  );
}

/** One kind of what was added by hand, and the way to add another. */
function Others(props: { kind: Exclude<Kind, "tools">; query: string; foot: number; onAsk: (text: string) => void }) {
  const list = signal<AddedList | null>(null);
  const failed = signal(false);
  const adding = signal(false);
  /** The form for an API and its key. */
  const keying = signal(false);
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
  const pull = createPull(load, () => failed() && Boolean(list()));

  const found = () => list()?.items.filter((item) => `${item.name} ${item.about}`.toLowerCase().includes(props.query.trim().toLowerCase())) ?? [];

  async function remove(item: Added) {
    if (!item.remove || !await confirm({ title: t("tools.remove_title", { name: item.name }), about: item.remove.text, yes: t("tools.remove") })) return;
    if (!await takeAway(item)) void noteOn((name) => t("tools.remove_failed", { name }), item.name, { kind: "error" });
    await load();
  }

  function add() {
    if (props.kind === "sites") return props.onAsk(t("tools.sites_ask"));
    if (props.kind === "apis") return keying.set(true);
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
    <>
      {pull.sign()}
      <Scroll class="flex-1" contentStyle={{ paddingHorizontal: 20, paddingBottom: props.foot }} keyboardShouldPersistTaps="handled" refreshing={pull.busy()} onRefresh={pull.start} pullValue={pull.pulled} refreshIndicator={pull.room}>
        <If when={failed() && !list()}><Blank text={t("common.load_failed")} onRetry={() => void load()} /></If>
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
        <NotListed open={keying()} only="key" may={{ sites: null, keys: list()?.canAdd ?? false, mcp: false }} onChat={props.onAsk} onSaved={() => void load()} onClose={() => keying.set(false)} />
        <Panel open={adding()} title={t("tools.mcp_add")} onClose={() => adding.set(false)}>
          <View class={`gap-4 pt-4 ${inset()}`}>
            <Field label={t("tools.name")} value={name()} onChange={name.set} disabled={busy()} />
            <Field label={t("tools.address")} placeholder="https://mcp.example.com" value={address()} onChange={address.set} disabled={busy()} onSubmit={() => void save()} />
            <Trouble text={refused() && t("tools.mcp_refused")} />
          </View>
          <View class={`pt-4 ${edge()}`}><Cta label={t("apps.connect")} disabled={busy() || !ready()} onPress={() => void save()} /></View>
        </Panel>
      </Scroll>
    </>
  );
}

/** Takes something away that was added by hand. Whether that worked. */
async function takeAway({ remove: gone }: Added) {
  const response = gone ? await teamPath(gone.path).then((path) => api(path, { method: "DELETE" })).catch(() => null) : null;
  if (!response?.ok) Haptics.notification("error");
  return Boolean(response?.ok);
}

/** Something added by hand, and the way to take it away. It asks in the same dialog, which stays and says why when that fails. */
function AddedPanel(props: { of: Added | null; onRemoved: () => void; onClose: () => void }) {
  /** It stays while the dialog fades out, so its words do too. */
  const item = signal<Added | null>(null);
  const asking = signal(false);
  const busy = signal(false);
  const failed = signal(false);
  onOpening(() => props.of !== null, () => batch(() => { item.set(props.of); asking.set(false); failed.set(false); }));
  async function remove() {
    const current = item();
    if (!current || busy()) return;
    batch(() => { busy.set(true); failed.set(false); });
    const gone = await takeAway(current);
    batch(() => { busy.set(false); failed.set(!gone); });
    if (!gone) return;
    props.onClose();
    props.onRemoved();
  }
  return (
    <FormPanel
      open={props.of !== null}
      testID="added"
      size={448}
      title={asking() ? t("tools.remove_title", { name: item()?.name ?? "" }) : item()?.name ?? ""}
      note={asking() ? undefined : item()?.about}
      onClose={props.onClose}
      foot={
        <If when={item()?.remove}>
          {/* The button that asks is not where the one that removes comes. */}
          <If when={asking()} else={<Cta look="away" class="mr-auto" label={t("tools.remove")} onPress={() => asking.set(true)} />}>
            <Cta look="quiet" label={t("common.cancel")} disabled={busy()} onPress={() => batch(() => { asking.set(false); failed.set(false); })} />
            <Cta look="danger" label={t("tools.remove")} busy={busy()} onPress={() => void remove()} />
          </If>
        </If>
      }
    >
      <Text class={`text-muted-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{asking() ? item()?.remove?.text ?? "" : t(item()?.remove ? "tools.custom_about" : "tools.custom_admin")}</Text>
      <Trouble text={failed() && t("tools.remove_failed", { name: item()?.name ?? "" })} />
    </FormPanel>
  );
}

/** The catalog's categories that have a name in the member's language. */
const CATEGORIES = [
  "cross_border_ecommerce", "marketing", "social", "finance", "data", "productivity", "communication", "documents", "ai", "storage", "design_media", "location", "developer_tools", "security",
] as const;
const categoryName = ({ id, displayName }: { id: string; displayName: string }) => {
  const known = CATEGORIES.find((name) => name === id);
  return known ? t(`category.${known}`) : displayName;
};
const EVERY = "";
/** How many cards a page begins with, and how many a press adds. */
const CARDS = 60;

const total = ({ active, reconnecting, expired }: ConnectorCounts) => active + reconnecting + expired;
/** "2 Private", in the form that the number takes. */
const countText = (scope: "team" | "shared" | "personal", count: number) => count === 1 ? t(`connectors.one_${scope}`) : t(`connectors.count_${scope}`, { count });
/** "1 Team · 2 Private", or that a sign-in ran out. An account shared with a department counts as shared, as in the console. */
function stateOf({ accounts }: ConnectorService) {
  if (!total(accounts)) return null;
  if (!accounts.active && accounts.expired) return { text: t("connectors.expired"), look: "text-destructive" };
  const parts = (["team", "shared", "personal"] as const).flatMap((scope) => { const count = total(accounts[scope]) + (scope === "shared" ? total(accounts.department) : 0); return count ? [countText(scope, count)] : []; });
  return { text: parts.join(" · "), look: "text-success" };
}

/** What a card of the grid shows: a service, or something added by hand. */
type Entry = { id: string; name: string; about: string | null; state: { text: string; look: string } | null; service?: ConnectorService; added?: Added };

function ToolCard(props: { entry: Entry; onPress: () => void }) {
  const service = () => props.entry.service;
  return (
    <Button
      testID={props.entry.id}
      onPress={props.onPress}
      class="min-h-[76px] flex-row items-center gap-3.5 rounded-xl border border-border bg-card px-4 py-3 active:bg-muted hover:border-input-hover hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-link"
    >
      <If when={service()} else={<View accessibilityElementsHidden class="h-8 w-8 items-center justify-center rounded-lg bg-foreground/75"><Text class="text-sm font-semibold text-background">{props.entry.name.slice(0, 1).toUpperCase()}</Text></View>}>
        {(one) => <View accessibilityElementsHidden class="h-8 w-8 items-center justify-center"><Logo bare service={one().service} url={one().iconUrl} name={one().displayName} size={32} /></View>}
      </If>
      <View class="min-w-0 shrink flex-1">
        <Text class={`truncate text-foreground ${named()}`}>{props.entry.name}</Text>
        <If when={props.entry.about}>{(about) => <Text class={`line-clamp-1 text-muted-foreground ${small()}`}>{about()}</Text>}</If>
      </View>
      <If when={props.entry.state}>{(state) => <Text class={`text-xs font-medium ${state().look}`}>{state().text}</Text>}</If>
    </Button>
  );
}

const Grid = (props: { children: JSX.Element }) => <View class="-mx-1.5 flex-row flex-wrap">{props.children}</View>;
const Cell = (props: { children: JSX.Element }) => <View class={`p-1.5 ${pageWidth() < 600 ? "w-full" : "w-1/2"}`}>{props.children}</View>;

/** What the member looks at among the integrations. It outlives the page, for whoever comes back from a service. */
const createLook = () => ({
  tab: signal<"all" | "connected" | "custom">("all"),
  query: signal(""),
  category: signal(EVERY),
  sort: signal<"popular" | "name">("popular"),
  shown: signal(CARDS),
  /** How far down they are. */
  at: 0,
});

/** Everything Setall can work in on one page, with what the member has first. */
function Integrations(props: { state: ConnectorsState; look: ReturnType<typeof createLook>; asked: string[]; back?: Back | null; banner?: JSX.Element; onAsk: (text: string) => void }) {
  const { state, look } = props;
  const { tab, query, category, sort, shown } = look;
  const adding = signal(false);
  const opened = signal<Added | null>(null);
  const custom = signal<Record<Exclude<Kind, "tools">, AddedList | null>>({ sites: null, apis: null, mcp: null });
  const read = signal(false);

  async function loadCustom() {
    const [sites, apis, mcp] = await Promise.all([READ.sites(), READ.apis(), READ.mcp()].map((list) => list.catch(() => null)));
    batch(() => { custom.set({ sites: sites ?? null, apis: apis ?? null, mcp: mcp ?? null }); read.set(true); });
  }
  void loadCustom();

  const added = (): Entry[] => (["sites", "apis", "mcp"] as const).flatMap((kind) => custom()[kind]?.items.map((item) => ({
    id: `${kind}-${item.id}`, name: item.name, about: item.about, added: item,
    state: { text: countText(kind === "sites" ? "personal" : "team", 1), look: "text-success" },
  })) ?? []);
  const customFailed = () => read() && Object.values(custom()).some((list) => !list);
  const may = () => mayAdd(custom());

  const asEntry = (service: ConnectorService): Entry => ({
    id: `service-${service.service}`, name: service.displayName, about: service.description, service,
    state: stateOf(service) ?? (props.asked.includes(service.service) ? { text: t("ask.asked"), look: "text-muted-foreground" } : null),
  });
  const entries = (): Entry[] => {
    const needle = query().trim().toLowerCase();
    const byName = (list: Entry[]) => sort() === "name" ? [...list].sort((one, other) => one.name.localeCompare(other.name)) : list;
    const fits = (service: ConnectorService) => (category() === EVERY || service.categoryIds.includes(category()))
      && (!needle || [service.service, service.displayName, ...service.searchAliases].join(" ").toLowerCase().includes(needle));
    const own = category() === EVERY ? added().filter(({ name, about }) => `${name} ${about}`.toLowerCase().includes(needle)) : [];
    if (tab() === "custom") return byName(own);
    const mine = byName(state.mine().filter(fits).map(asEntry));
    return tab() === "connected" ? mine : [...byName(own), ...mine, ...byName(state.others().filter(fits).map(asEntry))];
  };
  function set<T>(what: Signal<T>, next: T) {
    batch(() => { what.set(next); shown.set(CARDS); });
  }
  const categories = () => [{ value: EVERY, title: t("tools.all") }, ...(state.catalog()?.categories.filter(({ count }) => count).map((one) => ({ value: one.id, title: categoryName(one) })) ?? [])];
  /** Room for the categories beside the cards. */
  const aside = () => pageWidth() >= 916 && tab() !== "custom" && categories().length > 1;
  const nothing = () => {
    if (query().trim()) return t("tools.no_match", { name: query().trim() });
    return tab() === "connected" ? t("tools.none_connected") : tab() === "custom" ? t("tools.none_custom") : t("connectors.no_match");
  };
  return (
    <Page
      testID="tools" back={props.back} title={t("tools.title")} from={look.at} onScroll={(y) => { look.at = y; }}
      actions={<Do variant="outline" onPress={() => adding.set(true)}>{t("tools.add_custom")}</Do>}
      bar={
        <Filters search={<SearchField testID="tool-search" label={t("tools.search_all")} value={query()} onChange={(next) => set(query, next)} class="w-full" />}>
          <Views
            label={t("tools.show")}
            options={[{ value: "all", label: t("tools.all") }, { value: "connected", label: t("apps.connected"), count: state.mine().length }, { value: "custom", label: t("tools.custom"), count: added().length }]}
            value={tab()}
            onChange={(next) => batch(() => { set(tab, next); if (next === "custom") category.set(EVERY); })}
          />
          <If when={!aside() && tab() !== "custom"}>
            <Select class="w-44" cover={false} accessibilityLabel={t("tools.categories")} items={categories().map((one) => one.value === EVERY ? { ...one, title: t("tools.all_categories") } : one)} value={category()} onChange={({ value }) => set(category, value ?? EVERY)} />
          </If>
          <Select class="w-32" cover={false} accessibilityLabel={t("tools.sort")} items={[{ value: "popular", title: t("tools.popular") }, { value: "name", title: t("tools.by_name") }]} value={sort()} onChange={({ value }) => set(sort, value === "name" ? "name" : "popular")} />
        </Filters>
      }
    >
      <If when={props.banner}><View class="pb-6">{props.banner}</View></If>
      {/* The categories come before the cards for the keyboard, and stand after them. */}
      <View class="flex-row-reverse items-start gap-8">
        <If when={aside()}>
          <View testID="categories" class="w-60 rounded-xl border border-border bg-card p-2">
            <Text role="header" class="px-2.5 pb-3 pt-2 text-sm font-semibold leading-5 text-foreground">{t("tools.categories")}</Text>
            <Each of={categories()} key={(one) => one.value}>
              {(one) => {
                const on = () => one().value === category();
                return (
                  <Button
                    accessibilityState={{ selected: on() }}
                    onPress={() => set(category, one().value)}
                    class={`h-[34px] justify-center rounded-md px-2.5 focus-visible:ring-2 focus-visible:ring-link ${on() ? "bg-accent" : "active:bg-muted hover:bg-row-hover"}`}
                    style={{ marginBottom: 2 }}
                  >
                    <Text class={`truncate text-sm text-foreground ${on() ? "font-medium" : ""}`}>{one().title}</Text>
                  </Button>
                );
              }}
            </Each>
          </View>
        </If>
        <View class="min-w-0 flex-1">
          <SectionTitle first text={tab() === "all" ? categories().find(({ value }) => value === category())?.title ?? "" : t(tab() === "custom" ? "tools.custom" : "apps.connected")} />
          <If when={tab() === "custom" ? read() : state.catalog()} else={
            <If when={state.failed() && !state.open() && tab() !== "custom"} else={<Grid><Each of={[1, 2, 3, 4, 5, 6, 7, 8]}>{() => <Cell><Skeleton class="h-[76px] rounded-xl" /></Cell>}</Each></Grid>}>
              <Nothing text={t("common.load_failed")} onRetry={() => void state.load()} />
            </If>
          }>
            <If when={tab() === "custom" || state.catalog()?.runtime === "ready"} else={<Nothing text={t("connectors.none")} />}>
              <If when={entries().length} else={
                <View class="gap-3">
                  <Nothing text={nothing()} />
                  <If when={tab() !== "connected"}><View class="items-center"><TextButton label={t("tools.other_way")} onPress={() => adding.set(true)} /></View></If>
                </View>
              }>
                <Grid><Each of={entries().slice(0, shown())} key={(entry) => entry.id}>{(entry) => <Cell><ToolCard entry={entry()} onPress={() => { const { service, added: own } = entry(); if (service) state.visit(service); else if (own) opened.set(own); }} /></Cell>}</Each></Grid>
                <If when={shown() < entries().length}><View class="items-center pt-5"><Chip label={t("places.show_more")} onPress={() => shown.update((count) => count + CARDS)} /></View></If>
              </If>
            </If>
            <If when={customFailed() && tab() !== "connected"}><View class="pt-4"><Nothing text={t("tools.custom_failed")} onRetry={() => void loadCustom()} /></View></If>
          </If>
        </View>
      </View>
      <NotListed open={adding()} may={may()} name={query().trim()} onChat={props.onAsk} onSaved={() => void loadCustom()} onClose={() => adding.set(false)} />
      <AddedPanel of={opened()} onRemoved={() => void loadCustom()} onClose={() => opened.set(null)} />
    </Page>
  );
}

/**
 * What Setall can work in: the services of the catalog, and what was added by hand. A wide window shows them all, and a service on a
 * page of its own. On a phone a press on the title changes the kind, and a service opens in a sheet. With `jobs`, a service says what
 * Setall sends the member from it, and `banner` stands over the tools.
 */
export function ToolsPage(props: { state: ConnectorsState; onBack?: () => void; onAsk: (text: string) => void; jobs?: Jobs; onJob?: (job: OpenJob) => void; banner?: JSX.Element }) {
  const { state } = props;
  const { asked, add } = createAsked();
  void state.load();
  const look = createLook();
  // Leaving the page leaves its service too.
  cleanup(() => { if (state.paged()) state.show(null); });
  return (
    <If when={roomy()} else={<PhoneTools state={state} asked={asked()} onBack={props.onBack} onAsk={props.onAsk} />}>
      <If when={state.paged() && state.open()} else={<Integrations state={state} look={look} asked={asked()} back={props.onBack ? { label: t("common.back"), onPress: props.onBack } : null} banner={props.banner} onAsk={props.onAsk} />}>
        <ServicePage state={state} asked={asked()} onAsked={add} onBack={() => state.show(null)} jobs={props.jobs} onJob={props.onJob} />
      </If>
    </If>
  );
}

function PhoneTools(props: { state: ConnectorsState; asked: string[]; onBack?: () => void; onAsk: (text: string) => void }) {
  const { state } = props;
  const kind = signal<Kind>("tools");
  const query = signal("");
  const show = (next: Kind) => batch(() => { kind.set(next); query.set(""); });
  /** The other ways to connect what the search did not find. What the member may add is read once they search, so that it is there by then. */
  const may = signal<MayAdd | null>(null);
  const adding = signal(false);
  let asking = false;
  const allowed = async () => {
    const [sites, apis, mcp] = await Promise.all([READ.sites(), READ.apis(), READ.mcp()].map((list) => list.catch(() => null)));
    may.set(mayAdd({ sites, apis, mcp }));
    asking = Boolean(sites && apis && mcp);
  };
  effect(() => { if (query().trim() && !asking) { asking = true; void allowed(); } });
  /** The search floats over the end of the list, and on Android stands over its beginning. */
  const foot = () => (android() ? 8 : 50 + 24) + Math.max(safeArea().bottom, 16);
  const search = (look: string) => <SearchField testID="tool-search" label={t("tools.search")} value={query()} onChange={query.set} class={`rounded-full ${look}`} />;
  return (
    <View testID="tools" class="flex-1 bg-background pb-[env(keyboard-inset-height)]" style={{ paddingTop: topSpace() }}>
      <View class="w-full max-w-[760px] self-center px-4">
        <View class={`min-h-[47px] justify-center px-[50px] ${android() ? "items-start pl-[37px]" : "items-center"}`}><KindMenu kind={kind()} onChange={show} /></View>
        <If when={props.onBack}>{(back) => <View class="absolute left-4 top-0"><RoundBack onPress={() => back()()} /></View>}</If>
        <If when={android()}><View class="pt-2">{search("h-[52px] border-0 bg-bubble")}</View></If>
      </View>
      <View class="w-full max-w-[760px] flex-1 self-center">
        <If when={kind() === "tools"} else={<Each of={[kind() as Exclude<Kind, "tools">]} key={(only) => only}>{(only) => <Others kind={only()} query={query()} foot={foot()} onAsk={props.onAsk} />}</Each>}>
          <If when={state.catalog()} else={<If when={state.failed() && !state.open()} else={<Waiting class="px-5 py-8" />}><Blank text={t("common.load_failed")} onRetry={() => void state.load()} /></If>}>
            {(catalog) => <If when={catalog().runtime === "ready"} else={<Blank text={t("connectors.none")} />}><Catalog state={state} asked={props.asked} query={query()} foot={foot()} onOther={() => adding.set(true)} /></If>}
          </If>
        </If>
        <View class="pointer-events-none absolute inset-x-0 top-0 h-3 bg-linear-to-b from-background to-background/0" />
        <If when={!android()}>
          <View class="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-background from-65% to-background/0" style={{ height: foot() }} />
          <View class="absolute inset-x-5" style={{ bottom: Math.max(safeArea().bottom, 16) }}>{search("h-[50px] shadow-lg shadow-black/10")}</View>
        </If>
      </View>
      {/* What was added is on the list of its kind. */}
      <NotListed open={adding()} may={may() ?? { sites: null, keys: false, mcp: false }} name={query().trim()} onChat={props.onAsk} onSaved={(way) => show(way === "mcp" ? "mcp" : "apis")} onClose={() => adding.set(false)} />
    </View>
  );
}
