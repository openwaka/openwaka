import { batch, cleanup, effect, signal, Text, untracked, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { ConnectorService, DocRequestReply, DocRequests, Waiting, WaitingChange, WaitingItem } from "../../../packages/protocol/src/api";
import { DOC_ACCESS_COPY, docAccessText, type DocRequestAnswer } from "../../../packages/protocol/src/doc-access-copy";
import type { Locale } from "../../../packages/protocol/src/locale";
import { updateOf } from "../../../packages/protocol/src/morning-updates";
import { CHAT_APPS, runProblemText } from "../../../packages/protocol/src/run-problem";
import { momentText } from "./clock";
import type { ConnectorsState } from "./connectors";
import type { Jobs } from "./jobs";
import { Act, Failed, lined, Listing, Nothing, PartIcon, Screen, Section, Skeleton, type PartIconName } from "./page-parts";
import { Logo } from "./services";
import { api, get, language, me, openLink, teamPath, whileOpen } from "./session";
import type { Tasks } from "./tasks";
import { Mark, RIPPLE, TextButton, Trouble, wide, type Back } from "./ui";

const REFRESH_MS = 30_000;
/** How long the member can take back what they put away. */
const UNDO_MS = 8_000;
const DECISION = "/eve/v1/doc-access/decision";

type DocAsk = DocRequests["received"][number];
const askId = ({ docId, memberId }: DocAsk) => `${docId}:${memberId}`;

/** What waits for the member, wherever they have to answer it. The sidebar counts it, so this reads while the app is open. */
export function createActivity() {
  const feed = signal<Waiting | null>(null);
  /** The teammates who want to see a doc that the member may share. */
  const asks = signal<DocAsk[]>([]);
  const failed = signal(false);
  /** What the member has just put away, until it is too late to take it back. */
  const dismissed = signal<WaitingItem | null>(null);
  /** The row whose change did not work. */
  const trouble = signal<{ id: string; text: string } | null>(null);
  /** The request whose answer is on its way. */
  const deciding = signal<string | null>(null);
  let turn = 0;
  let closed = false;

  async function load() {
    const mine = ++turn;
    const next = await teamPath("activity").then((path) => get<Waiting>(path)).catch(() => null);
    const open = next?.openRequests ? await teamPath("activity/requests").then((path) => get<DocRequests>(path)).catch(() => null) : null;
    if (closed || mine !== turn) return;
    batch(() => {
      failed.set(!next);
      if (!next) return;
      feed.set(next);
      if (open || !next.openRequests) asks.set(open?.received.filter(({ state }) => state === "open") ?? []);
    });
  }

  const change = async (id: string, to: WaitingChange) =>
    (await teamPath("activity").then((path) => api(path, { method: "PATCH", body: { id, change: to } })).catch(() => null))?.ok ?? false;

  /** Puts an item away for this member. The task or the question itself stays as it is. */
  async function dismiss(item: WaitingItem) {
    trouble.set(null);
    feed.update((current) => current && { ...current, waiting: current.waiting.filter(({ id }) => id !== item.id) });
    const done = await change(item.id, "dismiss");
    if (closed) return;
    if (done) dismissed.set(item);
    else {
      trouble.set({ id: item.id, text: t("common.save_failed") });
      Haptics.notification("error");
    }
    await load();
  }

  async function undo() {
    const item = dismissed();
    dismissed.set(null);
    if (item) await change(item.id, "undo");
    await load();
  }

  /** The console marks what the member has opened, too. */
  const seen = (item: WaitingItem) => void change(item.id, "seen");

  async function decide(ask: DocAsk, decision: "allow" | "decline") {
    if (deciding()) return;
    batch(() => { deciding.set(askId(ask)); trouble.set(null); });
    const response = await api(DECISION, { method: "POST", body: { docId: ask.docId, memberId: ask.memberId, decision } }).catch(() => null);
    const answer: DocRequestAnswer = response?.ok ? (await response.json() as DocRequestReply).state : "failed";
    const settled = answer === "allowed" || answer === "declined";
    Haptics.notification(settled ? "success" : "error");
    await load();
    if (closed) return;
    batch(() => {
      deciding.set(null);
      if (!settled) trouble.set({ id: askId(ask), text: docAccessText(answer, ask, t("common.language") as Locale, "activity") });
    });
  }

  effect(() => {
    if (!dismissed()) return;
    const timer = setTimeout(() => dismissed.set(null), UNDO_MS);
    cleanup(() => clearTimeout(timer));
  });
  whileOpen(REFRESH_MS, () => void load());
  cleanup(() => { closed = true; });

  /** How many things wait. */
  const count = () => (feed()?.waiting.length ?? 0) + asks().length;
  return { feed, asks, failed, dismissed, trouble, deciding, count, load, dismiss, undo, seen, decide };
}

export type Activity = ReturnType<typeof createActivity>;

const capital = (text: string) => text.charAt(0).toLocaleUpperCase(language()) + text.slice(1);
/** The task that a run belongs to, read from the console's address of it. */
const taskOf = (item: WaitingItem) => /^\/reminders\/([^/?]+)/.exec(item.href ?? "")?.[1] ?? null;
/** The reasons that a new connection of the chat app puts right (packages/protocol/src/run-problem.ts). */
const APP_LOST = ["channel_not_connected", "whatsapp_not_linked", "telegram_not_linked", "imessage_not_linked"];

/** Everything that needs the member: what Waka may not do alone, what it asks, and the tasks that did not finish. */
export function ActivityPage(props: {
  back: Back | null; activity: Activity; jobs: Jobs; tasks: Tasks; connectors: ConnectorsState;
  /** Opens the member's own chat, or the conversation of the job with this ID. */
  onOpenChat: (jobId: string | null) => void;
  onOpenTask: (taskId: string) => void; onChatApps: () => void;
}) {
  const { activity, connectors } = props;
  void activity.load();
  void connectors.load();
  // Which service a task works in stands in the task.
  if (!untracked(props.tasks.list)) void props.tasks.load();

  const of = (kind: WaitingItem["kind"]) => activity.feed()?.waiting.filter((item) => item.kind === kind) ?? [];

  /** The service that a task works in, when the app can tell. */
  function serviceOf(item: WaitingItem): ConnectorService | null {
    const taskId = taskOf(item);
    const known = props.jobs.all().find((job) => job.task?.id === taskId)?.service;
    if (known) return connectors.find(known);
    const update = taskId && updateOf(props.tasks.find(taskId)?.instruction ?? "");
    return update && update.service ? connectors.catalog()?.services.find(({ displayName }) => displayName === update.service) ?? null : null;
  }
  const lost = (service: ConnectorService | null) => service && !service.accounts.active && service.accounts.expired ? service : null;

  /** The service that the member connects again from here, and the run that waited for it. */
  let mending: { service: string; item: WaitingItem } | null = null;
  effect(() => {
    const joined = connectors.joined();
    if (!joined || mending?.service !== joined) return;
    const { item } = mending;
    mending = null;
    untracked(() => void activity.dismiss(item));
  });
  async function mend(service: ConnectorService, item: WaitingItem) {
    mending = { service: service.service, item };
    batch(() => { connectors.clear(); connectors.joined.set(null); connectors.detail.set(null); connectors.open.set(service); connectors.failed.set(false); });
    await connectors.loadDetail(service);
    const expired = connectors.detail()?.accounts.filter(({ status, canManage }) => status === "expired" && canManage) ?? [];
    // With one account to sign in to again, nothing is left to choose.
    if (connectors.open() === service && expired.length === 1) connectors.reconnect(expired[0]!);
  }

  /** Where an item is handled: in this app, in another, or on a page of the console. */
  function open(item: WaitingItem) {
    activity.seen(item);
    const task = taskOf(item);
    if (task) return props.onOpenTask(task);
    if (item.url) return openLink(item.url);
    if (!item.href) return props.onOpenChat(null);
    const [path, query] = item.href.split("?");
    const params = new URLSearchParams(query);
    if (path === "/chat") return props.onOpenChat(params.get("job"));
    const team = me()?.orgId;
    if (team) params.set("org", team);
    openLink(`${path}?${params}`);
  }

  const place = ({ source, room }: WaitingItem) => {
    const name = source === "web" ? t("tasks.web") : source === "email" ? t("activity.email") : source === "goal" ? t("goals.title") : source === "task" ? t("tasks.title") : CHAT_APPS[source];
    return room ? `${name} ${source === "slack" ? "#" : ""}${room}` : name;
  };
  const inApp = ({ url, href }: WaitingItem) => !url && (!href || href.split("?")[0] === "/chat");
  const openText = (item: WaitingItem) => {
    if (inApp(item)) return t("activity.open_chat");
    return item.url && item.source in CHAT_APPS ? t("activity.open_app", { app: CHAT_APPS[item.source as keyof typeof CHAT_APPS] }) : t("activity.review");
  };

  /** Why a run needs a look. */
  function whyText(item: WaitingItem) {
    const service = lost(serviceOf(item));
    const at = item.at ? momentText(item.at, true) : "";
    if (service) return t("activity.expired", { app: service.displayName, when: at });
    const run = item.run;
    const channel = props.jobs.all().find((job) => job.task?.id === taskOf(item))?.task?.channel ?? props.tasks.find(taskOf(item) ?? "")?.channel ?? "web";
    const reason = run?.status === "awaiting_continuation" ? t("activity.goes_on")
      : run?.taskOutcome === "partial" || run?.taskOutcome === "blocked" ? t(`activity.${run.taskOutcome}`)
      : run?.status === "unknown" ? t("activity.unknown")
      : runProblemText(run?.status === "missed" ? "missed" : run?.reason ?? "", channel, t("common.language") as Locale);
    return at ? t("activity.reason", { when: capital(at), reason }) : reason;
  }

  const sourceIcon = ({ source }: WaitingItem): JSX.Element => {
    const icon: PartIconName | null = source === "goal" ? "target" : source === "task" ? "calendarDays" : source === "email" ? "mail" : null;
    return (
      <If when={icon} else={<If when={source === "web"} else={<Logo bare service={source} size={22} />}><Mark round size={24} /></If>}>
        {(name) => <PartIcon name={name()} size={20} class="tint-foreground" />}
      </If>
    );
  };

  const unfinished = (item: WaitingItem) => {
    const service = () => serviceOf(item);
    const expired = () => lost(service());
    const appLost = () => APP_LOST.includes(item.run?.reason ?? "");
    return (
      <>
        <Act look="plain" label={t("activity.dismiss")} about={item.title} onPress={() => void activity.dismiss(item)} />
        <If
          when={expired()}
          else={
            <If when={appLost()} else={<Act label={t(item.run?.status === "awaiting_continuation" ? "activity.answer" : "activity.open_task")} about={item.title} onPress={() => open(item)} />}>
              <Act label={t("connectors.reconnect")} about={item.title} onPress={props.onChatApps} />
            </If>
          }
        >
          {(gone) => <Act label={t("connectors.reconnect")} about={item.title} disabled={connectors.busy()} onPress={() => void mend(gone(), item)} />}
        </If>
      </>
    );
  };

  const troubleOf = (id: string) => activity.trouble()?.id === id ? activity.trouble()!.text : null;
  const copy = () => DOC_ACCESS_COPY[t("common.language") as Locale];

  return (
    <Screen testID="activity" title={t("activity.title")} note={t("activity.about")} back={props.back}>
      <If when={activity.dismissed()}>
        {(item) => (
          <View testID="dismissed" accessibilityLiveRegion="polite" class="mt-5 flex-row items-center gap-3 rounded-[12px] bg-muted px-4 py-2.5">
            <Text class="shrink flex-1 text-sm leading-5 text-muted-foreground">{t("activity.dismissed", { title: item().title })}</Text>
            <TextButton label={t("activity.undo")} onPress={() => void activity.undo()} />
          </View>
        )}
      </If>
      <If
        when={activity.feed()}
        else={<View class="pt-8"><If when={activity.failed()} else={<Skeleton />}><Failed onRetry={() => void activity.load()} /></If></View>}
      >
        <If when={activity.count()} else={<View class="pt-8"><Nothing title={t("activity.empty")} about={t("activity.empty_about")} /></View>}>
          <If when={of("approval").length}>
            <Section title={t("activity.approvals")}>
              <Listing>
                <Each of={of("approval")} key={(item) => item.id}>
                  {(item, index) => (
                    <Item class={lined(index())} icon={sourceIcon(item())} title={item().title} about={place(item())} trouble={troubleOf(item().id)} onOpen={() => open(item())}>
                      <Act look="solid" label={openText(item())} about={item().title} onPress={() => open(item())} />
                    </Item>
                  )}
                </Each>
              </Listing>
            </Section>
          </If>
          <If when={of("question").length}>
            <Section title={t("activity.questions")}>
              <Listing>
                <Each of={of("question")} key={(item) => item.id}>
                  {(item, index) => (
                    <Item class={lined(index())} icon={sourceIcon(item())} title={item().question ?? item().title} about={item().question ? item().title : place(item())} trouble={troubleOf(item().id)} onOpen={() => open(item())}>
                      <Act look="solid" label={t("activity.answer")} about={item().title} onPress={() => open(item())} />
                    </Item>
                  )}
                </Each>
              </Listing>
            </Section>
          </If>
          <If when={activity.asks().length}>
            <Section title={t("activity.requests")}>
              <Listing>
                <Each of={activity.asks()} key={askId}>
                  {(ask, index) => (
                    <Item
                      class={lined(index())} icon={<PartIcon name="fileText" size={20} class="tint-foreground" />} title={ask().title} about={t("activity.wants", { name: ask().name ?? copy().someone })}
                      trouble={troubleOf(askId(ask()))} onOpen={() => openLink(`/p/${ask().docId}`)}
                    >
                      <Act look="plain" label={copy().decline} about={ask().title} disabled={activity.deciding() !== null} onPress={() => void activity.decide(ask(), "decline")} />
                      <Act look="solid" label={copy().allow} about={ask().title} disabled={activity.deciding() !== null} onPress={() => void activity.decide(ask(), "allow")} />
                    </Item>
                  )}
                </Each>
              </Listing>
            </Section>
          </If>
          <If when={of("run").length}>
            <Section title={t("activity.unfinished")}>
              <Listing>
                <Each of={of("run")} key={(item) => item.id}>
                  {(item, index) => (
                    <Item
                      class={lined(index())} icon={<If when={serviceOf(item())} else={sourceIcon(item())}>{(service) => <Logo bare service={service().service} size={22} url={service().iconUrl} name={service().displayName} />}</If>}
                      title={item().title} about={whyText(item())} trouble={troubleOf(item().id)} onOpen={() => open(item())}
                    >
                      {unfinished(item())}
                    </Item>
                  )}
                </Each>
              </Listing>
            </Section>
          </If>
        </If>
      </If>
    </Screen>
  );
}

/** One thing that waits: what it is about, why, and what the member can do. On a phone the buttons stand under it. */
function Item(props: { icon: JSX.Element; title: string; about: string; trouble: string | null; class: string; onOpen: () => void; children: JSX.Element }) {
  return (
    <View testID="waiting" class={`${wide() ? "min-h-[69px] flex-row items-center gap-3 px-5" : "gap-3 px-4 py-3.5"} ${props.class}`}>
      <Button accessibilityLabel={props.title} onPress={props.onOpen} android={RIPPLE} class={`shrink flex-row gap-3.5 active:opacity-70 focus-visible:ring-2 focus-visible:ring-link ${wide() ? "flex-1 items-center self-stretch py-2.5" : "items-start"}`}>
        <View accessibilityElementsHidden class="h-10 w-10 items-center justify-center rounded-[10px] border border-border bg-white dark:bg-muted">{props.icon}</View>
        <View class="shrink flex-1">
          <Text class={`font-medium text-foreground ${wide() ? "text-sm leading-[21px]" : "text-base leading-[22px]"}`}>{props.title}</Text>
          <Text class="text-[13px] leading-5 text-muted-foreground">{props.about}</Text>
          <Trouble class="text-[13px] leading-5" text={props.trouble} />
        </View>
      </Button>
      <View class={`flex-row gap-2 ${wide() ? "items-center" : "flex-wrap justify-end"}`}>{props.children}</View>
    </View>
  );
}
