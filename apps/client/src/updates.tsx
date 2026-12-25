import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import { TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { ConnectorService, NewTask } from "../../../packages/protocol/src/api";
import type { Locale } from "../../../packages/protocol/src/locale";
import { firstUpdateMessage, MORNING, MORNING_UPDATES, readReport, updateRequest, type MorningUpdate } from "../../../packages/protocol/src/morning-updates";
import { createChat, type Kept } from "./chat";
import type { ConnectorsState } from "./connectors";
import { newJob, refusalText, scheduleText, type Jobs, type OpenJob } from "./jobs";
import { asSchedule, asWhen, EVERY_DAY, WhenPanel, type When } from "./schedule";
import { Logo, ServiceTile } from "./services";
import { api, me, openLink, teamPath } from "./session";
import { Blank, Card, Cta, divided, Icon, Mark, Option, Options, Page, Panel, Row, TextButton, Trouble, Waiting, type Back } from "./ui";
import { Headline, Parts, partsOf } from "./update";

/**
 * An update that Waka works on for the first time. `begun` says that its report is on the way to Slack, or there. A window that
 * gets wider or narrower makes the page again, and the member should not get the report twice.
 */
export type FirstUpdate = { kind: MorningUpdate; job: OpenJob; service: string | null; begun?: boolean };

const locale = () => t("common.language") as Locale;
/** What Waka does for one update. This app draws a `report` (`update.tsx`), and a chat app gets a `message`. */
const request = ({ id }: MorningUpdate, service: string | null, form: "report" | "message") => updateRequest(id, service ?? "", form, locale());

/** The services an update can use here. */
const choices = (kind: MorningUpdate, state: ConnectorsState) => kind.services.flatMap((id) => state.find(id) ?? []);
const working = (service: ConnectorService) => service.accounts.active > 0;

/** Asks which number the member wants to see every morning, and has them connect what it takes. */
export function PickPage(props: { back?: Back | null; state: ConnectorsState; onStart: (update: FirstUpdate) => void; onSkip?: () => void }) {
  const { state } = props;
  /** The update whose service is being connected. */
  const wanted = signal<{ kind: MorningUpdate; service: ConnectorService } | null>(null);
  const asking = signal<MorningUpdate | null>(null);
  void state.load();

  const kinds = () => MORNING_UPDATES.filter((kind) => {
    const offered = choices(kind, state);
    return kind.connected ? offered.some(working) : !kind.services.length || offered.length > 0;
  });

  function begin(kind: MorningUpdate, service: ConnectorService | null) {
    wanted.set(null);
    const name = service?.displayName ?? null;
    props.onStart({ kind, service: name, job: newJob({ title: t(`update.${kind.id}`), service: service?.service, quiet: true, text: request(kind, name, "report") }) });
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
  return (
    <Page narrow testID="updates" back={props.back} title={t("update.pick")} foot={props.onSkip && <Cta look="plain" label={t("update.skip")} onPress={() => props.onSkip?.()} />}>
      <If when={state.catalog()} else={<If when={state.failed()} else={<Waiting class="py-6" />}><Blank text={t("common.load_failed")} onRetry={() => void state.load()} /></If>}>
        <Card class="mt-5">
          <Each of={kinds()} key={(kind) => kind.id}>
            {(kind, index) => (
              <Row
                class={divided(index())}
                title={t(`update.${kind().id}`)}
                detail={names(kind())}
                lead={<View class="w-8 items-center"><If when={kind().services[0]} else={<Icon name="globe" size={28} class="tint-link" />}>{(service) => <Logo bare service={service()} size={30} />}</If></View>}
                onPress={() => pick(kind())}
              />
            )}
          </Each>
        </Card>
      </If>
      <Panel open={asking() !== null} title={t("update.which")} onClose={() => asking.set(null)}>
        <Options>
          <Each of={asking() ? choices(asking()!, state) : []} key={(service) => service.service}>
            {(service) => <Option title={service().displayName} lead={<Logo bare service={service().service} size={30} url={service().iconUrl} name={service().displayName} />} onPress={() => { const kind = asking(); if (kind) void use(kind, service()); }} />}
          </Each>
        </Options>
      </Panel>
    </Page>
  );
}

/**
 * The first report. With Slack it goes to the member's own chat with Waka there by itself, and so do the next ones. Without
 * Slack, or when that did not work, the member says whether they want them in this app. When Waka has a question or no number,
 * `onTalk` goes on in the job's conversation.
 */
export function UpdatePage(props: {
  back: Back; update: FirstUpdate; jobs: Jobs; kept: Kept; inSlack: boolean;
  onTalk: () => void; onNext: () => void; onAnother: () => void; onLeave: () => void;
}) {
  const { jobs, update } = props;
  const { kind, job, service } = update;
  const chat = createChat(job, props.kept, () => void jobs.load());
  const chosen = signal<When>({ time: MORNING, weekdays: kind.weekday ? [kind.weekday] : EVERY_DAY });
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

  /** Has Waka do this again at its time, and write to the member in Slack or in the job's conversation in this app. */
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
    const why = made ? null : await refusalText(response);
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

  /** The report is not here yet. In Slack the next ones come all the same. */
  function leave() {
    if (props.inSlack) void repeat("slack");
    props.onLeave();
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
        <If when={report()} else={<Cta look="plain" label={t(chat.failed() ? "common.retry" : "update.leave")} disabled={!chat.failed() && !jobs.find(job.id)} onPress={() => chat.failed() ? chat.begin() : leave()} />}>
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
            <Text role="header" accessibilityLiveRegion="polite" class="text-pretty text-[30px] font-bold leading-9 text-foreground">{t(chat.failed() ? "update.failed" : "update.working")}</Text>
            <Text class="text-pretty text-base leading-6 text-muted-foreground">{t(chat.failed() ? "chat.failed" : "update.working_about")}</Text>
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
