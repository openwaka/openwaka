import { batch, cleanup, computed, effect, signal, Text, untracked, View, windowSize } from "nsh";
import { TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { ConnectorService, NewTask } from "../../../packages/protocol/src/api";
import type { Locale } from "../../../packages/protocol/src/locale";
import { firstUpdateMessage, MORNING, MORNING_UPDATES, readReport, updateRequest, type MorningUpdate } from "../../../packages/protocol/src/morning-updates";
import { createChat, type Kept } from "./chat";
import { Working } from "./chat-parts";
import type { ConnectorsState } from "./connectors";
import { newJob, refusalText, scheduleText, type Jobs, type OpenJob } from "./jobs";
import { Mark } from "./mark";
import { noteOn } from "./notes";
import { asSchedule, asWhen, EVERY_DAY, WhenPanel, type When } from "./schedule";
import { Logo, ServiceTile } from "./services";
import { api, me, openLink, teamPath } from "./session";
import { Blank, Card, Chip, Cta, dense, DialogScroll, divided, Icon, onOpening, Option, Options, Page, Panel, Row, TextButton, Trouble, Waiting, type Back } from "./ui";
import { Headline, Parts, partsOf } from "./update";

/**
 * An update that Setall works on for the first time. `begun` says that its report is on the way to Slack, or there. A window that
 * gets wider or narrower makes the page again, and the member should not get the report twice.
 */
export type FirstUpdate = { kind: MorningUpdate; job: OpenJob; service: string | null; begun?: boolean };

/** How long the server may take to have the job of a member who has left the page. */
const ARRIVES_MS = 30_000;

const locale = () => t("common.language") as Locale;
/** What Setall does for one update. This app draws a `report` (`update.tsx`), and a chat app gets a `message`. */
const request = ({ id }: MorningUpdate, service: string | null, form: "report" | "message") => updateRequest(id, service ?? "", form, locale());

/** When an update comes, until the member chooses. */
const usual = ({ weekday }: MorningUpdate): When => ({ time: MORNING, weekdays: weekday ? [weekday] : EVERY_DAY });

/** The services an update can use here. */
const choices = (kind: MorningUpdate, state: ConnectorsState) => kind.services.flatMap((id) => state.find(id) ?? []);
const working = (service: ConnectorService) => service.accounts.active > 0;

/** Follows the member from an update they pick, over the service it needs, to `onReady`, once Setall can do it. */
function createPicker(state: ConnectorsState, onReady: (kind: MorningUpdate, service: ConnectorService | null) => void) {
  /** The update whose service is being connected. */
  const wanted = signal<{ kind: MorningUpdate; service: ConnectorService } | null>(null);
  /** The update that several services can bring. */
  const asking = signal<MorningUpdate | null>(null);
  void state.load();

  const kinds = () => MORNING_UPDATES.filter((kind) => {
    const offered = choices(kind, state);
    return kind.connected ? offered.some(working) : !kind.services.length || offered.length > 0;
  });

  function begin(kind: MorningUpdate, service: ConnectorService | null) {
    wanted.set(null);
    onReady(kind, service);
  }

  async function use(kind: MorningUpdate, service: ConnectorService) {
    asking.set(null);
    if (working(service)) return begin(kind, service);
    wanted.set({ kind, service });
    if (await state.start(service) && wanted()?.service === service) begin(kind, service);
  }

  function pick(kind: MorningUpdate) {
    const offered = choices(kind, state);
    if (!offered.length) return begin(kind, null);
    const ready = offered.find(working);
    if (ready || offered.length === 1) return void use(kind, ready ?? offered[0]!);
    asking.set(kind);
  }

  // The person comes back from the browser to a service that is connected now.
  effect(() => {
    const goal = wanted();
    if (goal && state.joined() === goal.service.service) untracked(() => begin(goal.kind, goal.service));
  });

  const names = (kind: MorningUpdate) => choices(kind, state).map(({ displayName }) => displayName).join(t("apps.or")) || t("update.no_tool");
  /** Whether Setall can begin at once. */
  const ready = (kind: MorningUpdate) => { const offered = choices(kind, state); return !offered.length || offered.some(working); };
  return { kinds, names, ready, asking, pick, use, drop: () => { wanted.set(null); asking.set(null); } };
}

/** The logo of an update's service, or a globe for one that needs none. */
const KindLogo = (props: { kind: MorningUpdate; size: number }) => (
  <If when={props.kind.services[0]} else={<Icon name="globe" size={props.size - 2} class="tint-link" />}>{(service) => <Logo bare service={service()} size={props.size} />}</If>
);

/** Asks which number the member wants to see every morning, and has them connect what it takes. */
export function PickPage(props: { back?: Back | null; state: ConnectorsState; onStart: (update: FirstUpdate) => void; onSkip?: () => void }) {
  const { state } = props;
  const { kinds, names, ready, asking, pick, use } = createPicker(state, (kind, service) => {
    const name = service?.displayName ?? null;
    props.onStart({ kind, service: name, job: newJob({ title: t(`update.${kind.id}`), service: service?.service, quiet: true, text: request(kind, name, "report") }) });
  });
  return (
    <Page narrow testID="updates" back={props.back} title={t("update.pick")} note={dense() ? t("update.pick_about") : undefined} foot={props.onSkip && <Cta look="plain" label={t("update.skip")} onPress={() => props.onSkip?.()} />}>
      <If when={state.catalog()} else={<If when={state.failed()} else={<Waiting class="py-6" />}><Blank text={t("common.load_failed")} onRetry={() => void state.load()} /></If>}>
        <Card class={dense() ? "" : "mt-5"}>
          <Each of={kinds()} key={(kind) => kind.id}>
            {(kind, index) => (
              <Row
                class={divided(index())}
                title={t(`update.${kind().id}`)}
                detail={ready(kind()) ? names(kind()) : t("update.connect_first", { names: names(kind()) })}
                lead={<View class="w-8 items-center"><KindLogo kind={kind()} size={30} /></View>}
                onPress={() => pick(kind())}
              />
            )}
          </Each>
        </Card>
      </If>
      <WhichPanel kind={asking()} state={state} onPick={(kind, service) => void use(kind, service)} onClose={() => asking.set(null)} />
    </Page>
  );
}

/** Asks which of its services an update should use. */
function WhichPanel(props: { kind: MorningUpdate | null; state: ConnectorsState; onPick: (kind: MorningUpdate, service: ConnectorService) => void; onClose: () => void }) {
  return (
    <Panel open={props.kind !== null} title={t("update.which")} onClose={props.onClose}>
      <Options>
        <Each of={props.kind ? choices(props.kind, props.state) : []} key={(service) => service.service}>
          {(service) => <Option title={service().displayName} lead={<Logo bare service={service().service} size={dense() ? 28 : 30} url={service().iconUrl} name={service().displayName} />} onPress={() => { if (props.kind) props.onPick(props.kind, service()); }} />}
        </Each>
      </Options>
    </Panel>
  );
}

/** The order in which the dialog lists them, by how many teams have the tool. */
const ORDER: MorningUpdate["id"][] = ["sales", "ads", "signups", "visitors", "shipped", "prices", "emails", "meetings"];

/**
 * The same choice over the page with the scheduled tasks. One that Setall can do begins with its next morning, and the dialog stays for
 * more. `added` says which the member has, and `onAdd` creates the task and gives what went wrong.
 */
export function PickDialog(props: { open: boolean; state: ConnectorsState; inSlack: boolean; added: (id: MorningUpdate["id"]) => boolean; onAdd: (task: Record<string, unknown>) => Promise<string | null>; onClose: () => void }) {
  const { state } = props;
  const busy = signal<MorningUpdate["id"] | null>(null);
  const refused = signal<string | null>(null);
  const picker = createPicker(state, (kind, service) => void add(kind, service));
  onOpening(() => props.open, () => { picker.drop(); refused.set(null); void state.load(); });

  async function add(kind: MorningUpdate, service: ConnectorService | null) {
    if (busy() || props.added(kind.id)) return;
    batch(() => { busy.set(kind.id); refused.set(null); });
    const why = await props.onAdd({
      title: t(`update.${kind.id}`), instruction: request(kind, service?.displayName ?? null, props.inSlack ? "message" : "report"),
      schedule: asSchedule(usual(kind)), platform: props.inSlack ? "slack" : "web",
    });
    batch(() => { busy.set(null); refused.set(why); });
    Haptics.notification(why ? "error" : "success");
  }

  const kinds = () => ORDER.flatMap((id) => picker.kinds().find((kind) => kind.id === id) ?? []);
  const close = () => { picker.drop(); props.onClose(); };
  return (
    <Panel open={props.open} title={t("update.templates")} note={t(props.inSlack ? "update.to_slack" : "update.to_app")} onClose={close}>
      <View class={`pb-1 pt-4 ${dense() ? "px-5" : "px-6"}`}>
        <If when={state.catalog()} else={<If when={state.failed()} else={<Waiting class="py-6" />}><Blank text={t("common.load_failed")} onRetry={() => void state.load()} /></If>}>
          <Card testID="kinds">
            <DialogScroll tall={Math.min(438, windowSize().height * 0.55)}>
              <Each of={kinds()} key={(kind) => kind.id}>
                {(kind, index) => {
                  const name = () => t(`update.${kind().id}`);
                  return (
                    <View class={`min-h-[61px] flex-row items-center gap-[13px] px-4 py-2 ${divided(index())}`}>
                      <View class="w-7 items-center"><KindLogo kind={kind()} size={28} /></View>
                      <View class="shrink flex-1">
                        <Text class="text-sm font-medium leading-[21px] text-foreground">{name()}</Text>
                        <Text class="text-[13px] leading-5 text-muted-foreground">{`${picker.names(kind())} · ${scheduleText(asSchedule(usual(kind())))}`}</Text>
                      </View>
                      <If
                        when={props.added(kind().id)}
                        else={<Chip label={t(picker.ready(kind()) ? "update.put" : "apps.connect")} about={name()} disabled={busy() !== null && busy() !== kind().id} busy={busy() === kind().id} onPress={() => picker.pick(kind())} />}
                      >
                        <View class="flex-row items-center gap-1.5"><Icon name="check" size={16} class="tint-success" /><Text class="text-sm font-medium text-success">{t("update.added")}</Text></View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </DialogScroll>
          </Card>
        </If>
        <Trouble class="pt-3" text={refused()} />
      </View>
      <WhichPanel kind={picker.asking()} state={state} onPick={(kind, service) => void picker.use(kind, service)} onClose={() => picker.asking.set(null)} />
    </Panel>
  );
}

/**
 * The first report. With Slack it goes to the member's own chat with Setall there by itself, and so do the next ones. Without
 * Slack, or when that did not work, the member says whether they want them in this app. When Setall has a question or no number,
 * `onTalk` goes on in the job's conversation.
 */
export function UpdatePage(props: {
  back: Back; update: FirstUpdate; jobs: Jobs; kept: Kept; inSlack: boolean;
  onTalk: () => void; onNext: () => void; onAnother: () => void; onLeave: () => void;
}) {
  const { jobs, update } = props;
  const { kind, job, service } = update;
  const chat = createChat(job, props.kept, () => void jobs.load());
  const chosen = signal<When>(usual(kind));
  const changing = signal(false);
  const busy = signal(false);
  /** Slack has confirmed the report. */
  const sent = signal(false);
  const refused = signal<string | null>(null);
  let closed = false;
  cleanup(() => { closed = true; });

  const answer = computed(() => chat.sending() ? null : chat.items().findLast(({ role }) => role === "assistant") ?? null);
  const report = computed(() => answer() && readReport(answer()!.text));
  effect(() => { if (answer() && !report()) untracked(props.onTalk); });

  /** The job, once the server has the automation that repeats it. */
  const live = () => { const found = jobs.find(job.id); return found?.task ? found : null; };
  const when = () => asWhen(live()?.task?.schedule) ?? chosen();
  const schedule = () => live()?.task?.status === "paused" ? t("job.paused") : scheduleText(asSchedule(when()));
  /** Whether the member has to decide where the next ones go. */
  const asks = () => !props.inSlack || refused() !== null;

  /** Has Setall do this again at its time, and write to the member in Slack or in the job's conversation in this app. */
  async function repeat(platform: "slack" | "web") {
    if (busy()) return;
    const inSlack = platform === "slack";
    const first = inSlack ? report() : null;
    busy.set(true);
    if (inSlack) { update.begun = true; refused.set(null); }
    const body = {
      title: job.title, instruction: request(kind, service, inSlack ? "message" : "report"), schedule: asSchedule(chosen()), job: job.id, platform,
      ...(first && { firstResult: firstUpdateMessage(first, { name: me()?.user?.name.split(/\s+/)[0] ?? "", when: schedule(), locale: locale() }) }),
    };
    const response = await teamPath("reminders").then((path) => api(path, { method: "POST", body })).catch(() => null);
    const made = response?.ok ? await response.json().catch(() => null) as NewTask | null : null;
    sent.set(Boolean(made?.firstResultSent));
    const why = made ? null : await refusalText(response, "tasks.create_failed");
    // A dropped connection says nothing about the automation. The job does.
    await jobs.load();
    const done = Boolean(made || live());
    if (inSlack) update.begun = done;
    if (closed) return;
    busy.set(false);
    Haptics.notification(done ? "success" : "error");
    if (done && !inSlack) return props.onNext();
    refused.set(done ? null : why);
  }

  // It goes out once, however often the conversation is read again.
  effect(() => {
    if (!report() || !props.inSlack) return;
    untracked(() => { if (!update.begun && !live() && !refused()) void repeat("slack"); });
  });

  /**
   * The report is not here yet. The member need not stay for it: the home page has the job as soon as the server does, and in Slack the
   * next ones come all the same. It says so when the job never got there, which this page would have shown.
   */
  async function leave() {
    const team = me()?.orgId, { inSlack } = props;
    if (jobs.find(job.id)) {
      if (inSlack) void repeat("slack");
      return props.onLeave();
    }
    props.onLeave();
    const until = Date.now() + ARRIVES_MS;
    while (!jobs.find(job.id)) {
      if (me()?.orgId !== team) return;
      if (Date.now() > until) return void noteOn((title) => t("update.lost", { title }), job.title, { kind: "error", duration: 8_000 });
      await new Promise((resolve) => { setTimeout(resolve, 1_000); });
      await jobs.load();
    }
    if (inSlack) await repeat("slack");
  }

  /** A new time also turns a paused one on again. */
  async function save(next: When) {
    const current = live();
    chosen.set(next);
    if (current) {
      busy.set(true);
      await jobs.change(current, { schedule: asSchedule(next), status: "active" });
      busy.set(false);
    }
    changing.set(false);
  }

  function turnOff() {
    const current = live();
    changing.set(false);
    if (current) void jobs.setActive(current, false);
  }

  return (
    <Page
      narrow
      testID="first-update"
      back={report() && !asks() ? null : props.back}
      foot={
        <If when={report()} else={<Cta look={chat.failed() && dense() ? "solid" : "plain"} label={t(chat.failed() ? "common.retry" : "update.leave")} onPress={() => chat.failed() ? chat.begin() : void leave()} />}>
          <Trouble class="pb-1 text-center" text={refused() ?? (jobs.unsaved()?.id === job.id && jobs.unsaved()?.text)} />
          <If when={!asks()}>
            <View class="flex-row items-center justify-center gap-2">
              <If when={sent()}><Icon name="check" size={18} class="tint-success" /></If>
              <Text accessibilityLiveRegion="polite" class={`shrink text-base leading-6 ${sent() ? "font-semibold text-success" : "text-muted-foreground"}`}>{t(sent() ? "update.sent" : live() ? "update.next" : "update.sending")}</Text>
            </View>
          </If>
          <View class="flex-row flex-wrap items-center justify-center gap-x-3 pb-1">
            <Text class="text-[15px] leading-5 text-muted-foreground">{schedule()}</Text>
            <TextButton label={t("update.change")} disabled={!asks() && !live()} onPress={() => changing.set(true)} />
          </View>
          <If
            when={asks()}
            else={
              <>
                <Cta label={t("update.continue")} onPress={props.onNext} />
                <Cta look="pale" label={t("update.add")} onPress={props.onAnother} />
              </>
            }
          >
            <If when={props.inSlack}><Cta label={t("common.retry")} disabled={busy()} onPress={() => void repeat("slack")} /></If>
            <Cta look={props.inSlack ? "pale" : "solid"} label={t("update.in_app")} disabled={busy()} onPress={() => void repeat("web")} />
            <Cta look="plain" label={t("update.not_now")} onPress={props.onLeave} />
          </If>
        </If>
      }
    >
      <If
        when={report()}
        else={
          <View class="gap-4 pt-3">
            <View class="flex-row items-center gap-3">
              <Mark size={57} mood={chat.failed() ? "problem" : "working"} />
              <If when={job.service}>{(id) => <ServiceTile service={id()} size={57} />}</If>
            </View>
            <Text role="header" accessibilityLiveRegion="polite" class={`text-pretty text-foreground ${dense() ? "text-[26px] font-semibold leading-8" : "text-[30px] font-bold leading-9"}`}>{t(chat.failed() ? "update.failed" : "update.working")}</Text>
            <Text class={`text-pretty text-muted-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{t(chat.failed() ? "chat.failed" : "update.working_about")}</Text>
            <If when={!dense() && !chat.failed()}><Working text={chat.doing()} /></If>
          </View>
        }
      >
        {(shown) => (
          <View class="gap-5 pt-3">
            <Headline large of={shown()} />
            <Parts of={partsOf(TextView.parse(shown().rest))} onLink={openLink} />
          </View>
        )}
      </If>
      <WhenPanel open={changing()} when={when()} busy={busy()} onClose={() => changing.set(false)} onSave={(next) => void save(next)} onOff={live()?.task?.status === "active" ? turnOff : undefined} />
    </Page>
  );
}
