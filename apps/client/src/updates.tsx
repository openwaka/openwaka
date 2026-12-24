import { computed, effect, signal, Text, untracked, View } from "nsh";
import { TextView } from "nsh/base";
import { t } from "nsh/i18n";

import type { ConnectorService } from "../../../packages/protocol/src/api";
import { createChat, type Kept } from "./chat";
import type { ConnectorsState } from "./connectors";
import { newJob, refusalText, scheduleText, type OpenJob } from "./jobs";
import { asSchedule, EVERY_DAY, WhenPanel, WherePanel, type When } from "./schedule";
import { Logo, ServiceTile } from "./services";
import { api, openLink, teamPath } from "./session";
import { Blank, Card, Cta, divided, Icon, Mark, Option, Options, Page, Panel, Row, TextButton, Trouble, Waiting, type Back } from "./ui";
import { readUpdate, UpdateView } from "./update";

/** A number for every morning, and the services that know it. Any one of them does, and without any Waka needs no tool. */
const KINDS = [
  // A shop needs an app of its own before it can connect here, so only a team that has done that sees this one.
  { id: "sales", services: ["shopify"], connected: true },
  { id: "visitors", services: ["google_analytics"] },
  { id: "ads", services: ["googleads"] },
  { id: "shipped", services: ["github"], weekday: 1 },
  { id: "signups", services: ["posthog"] },
  { id: "prices", services: [], weekday: 1 },
  { id: "emails", services: ["gmail", "outlook"], own: true },
  { id: "meetings", services: ["googlecalendar", "outlook_calendar"], own: true },
] as const satisfies { id: string; services: string[]; connected?: boolean; weekday?: number; own?: boolean }[];
type Kind = (typeof KINDS)[number] & { weekday?: number; own?: boolean; connected?: boolean };

const TIME = "08:30";

/** An update that Waka works on for the first time. */
export type FirstUpdate = { kind: Kind; job: OpenJob; service: string | null };

/** What Waka does for one update. In the app its reply is drawn as a report (`update.tsx`), and other apps get a short message. */
const instruction = ({ id }: Kind, service: string | null, form: "as_report" | "as_post") => `${t(`update.${id}_ask`, { service: service ?? "" })}\n\n${t(`update.${form}`)}`;

/** The services an update can use here. */
const choices = (kind: Kind, state: ConnectorsState) => kind.services.flatMap((id) => state.find(id) ?? []);
const working = (service: ConnectorService) => service.accounts.active > 0;

/** Asks which number the member wants to see every morning, and has them connect what it takes. */
export function PickPage(props: { back?: Back | null; state: ConnectorsState; onStart: (update: FirstUpdate) => void; onSkip?: () => void }) {
  const { state } = props;
  /** The update whose service is being connected. */
  const wanted = signal<{ kind: Kind; service: ConnectorService } | null>(null);
  const asking = signal<Kind | null>(null);
  void state.load();

  const kinds = () => KINDS.filter((kind: Kind) => {
    const offered = choices(kind, state);
    return kind.connected ? offered.some(working) : !kind.services.length || offered.length > 0;
  });

  function begin(kind: Kind, service: ConnectorService | null) {
    wanted.set(null);
    props.onStart({ kind, service: service?.displayName ?? null, job: newJob({ title: t(`update.${kind.id}`), service: service?.service, quiet: true, text: instruction(kind, service?.displayName ?? null, "as_report") }) });
  }

  async function use(kind: Kind, service: ConnectorService) {
    asking.set(null);
    if (working(service)) return begin(kind, service);
    wanted.set({ kind, service });
    if (await state.start(service) && wanted()?.service === service) begin(kind, service);
  }

  function pick(kind: Kind) {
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

  const names = (kind: Kind) => choices(kind, state).map(({ displayName }) => displayName).join(t("apps.or")) || t("update.no_tool");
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

/** What was scheduled, for the page that follows. */
export type Scheduled = { headline: string; service: string | null; note: string };

/**
 * The first report, and the question where it should go every morning. `canPost` says that the member may choose a Slack
 * channel. When Waka has a question or no number, `onTalk` goes on in the job's conversation.
 */
export function UpdatePage(props: { back: Back; update: FirstUpdate; kept: Kept; canPost: boolean; onChange: () => void; onTalk: () => void; onScheduled: (scheduled: Scheduled) => void; onLeave: () => void }) {
  const { kind, job, service } = props.update;
  const chat = createChat(job, props.kept, props.onChange);
  const when = signal<When>({ time: TIME, weekdays: kind.weekday ? [kind.weekday] : EVERY_DAY });
  const panel = signal<"when" | "where" | null>(null);
  const busy = signal(false);
  const refused = signal<string | null>(null);

  const answer = computed(() => chat.sending() ? null : chat.items().findLast(({ role }) => role === "assistant") ?? null);
  const report = computed(() => answer() && readUpdate(TextView.parse(answer()!.text)));
  effect(() => { if (answer() && !report()) untracked(props.onTalk); });

  const schedule = () => scheduleText(asSchedule(when()));
  /** Repeats it in the job's conversation, or in the Slack channel. */
  async function repeat(channel?: { id: string; name: string }) {
    if (busy()) return;
    busy.set(true);
    refused.set(null);
    const body = {
      title: job.title, instruction: instruction(kind, service, channel ? "as_post" : "as_report"), schedule: asSchedule(when()), job: job.id,
      ...(channel && { platform: "slack", channelId: channel.id }),
    };
    const response = await teamPath("reminders").then((path) => api(path, { method: "POST", body })).catch(() => null);
    busy.set(false);
    panel.set(null);
    if (!response?.ok) return refused.set(await refusalText(response));
    props.onScheduled({ headline: report()!.headline, service: job.service, note: channel ? `${schedule()}${t("common.comma")}#${channel.name}` : schedule() });
  }

  return (
    <Page
      narrow
      testID="first-update"
      back={props.back}
      foot={
        <If when={report()} else={<Cta look="plain" label={t(chat.failed() ? "common.retry" : "update.leave")} onPress={() => chat.failed() ? chat.begin() : props.onLeave()} />}>
          <View class="flex-row flex-wrap items-center justify-center gap-x-3 pb-1">
            <Text class="text-[15px] leading-5 text-muted-foreground">{schedule()}</Text>
            <TextButton label={t("when.change")} onPress={() => panel.set("when")} />
          </View>
          <Trouble class="pb-1 text-center" text={refused()} />
          <If when={props.canPost && !kind.own}><Cta label={t("update.post")} disabled={busy()} onPress={() => panel.set("where")} /></If>
          <Cta look={props.canPost && !kind.own ? "pale" : "solid"} label={t(props.canPost && !kind.own ? "update.only_me" : "update.to_me")} disabled={busy()} onPress={() => void repeat()} />
          <Cta look="plain" label={t("update.not_now")} onPress={props.onLeave} />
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
        {(update) => <View class="pt-3"><UpdateView large of={update()} onLink={openLink} /></View>}
      </If>
      <WhenPanel open={panel() === "when"} when={when()} onClose={() => panel.set(null)} onSave={(next) => { when.set(next); panel.set(null); }} />
      <WherePanel open={panel() === "where"} note={schedule()} busy={busy()} onClose={() => panel.set(null)} onPick={(channel) => void repeat(channel)} />
    </Page>
  );
}
