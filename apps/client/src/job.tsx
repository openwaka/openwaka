import { computed, effect, signal, Text, untracked, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { JobResult, JobTask } from "../../../packages/protocol/src/api";
import { readReport } from "../../../packages/protocol/src/morning-updates";
import { createChat, type Kept } from "./chat";
import { report } from "./confirm";
import type { Doc } from "./docs";
import { keepDraft, type Drafts } from "./drafts";
import { FilesPanel, readReply, type Attachment } from "./files";
import { jobChoices, type JobActions } from "./job-menu";
import { isPrivate, placeText, runText, scheduleText, taskText, type Jobs, type OpenJob } from "./jobs";
import { createNextStep } from "./next-step";
import { Bar, Conversation, createRoom, Dock, isReport, Stream, type Room } from "./room";
import type { Requests } from "./requests";
import { asSchedule, asWhen, WhenPanel, WherePanel } from "./schedule";
import { Logos, ServiceTile } from "./services";
import { myTeam } from "./session";
import { SetupNote, type Setup } from "./setup";
import { barItem, Card, Cta, Icon, IconButton, Mark, Option, Options, Panel, TextButton, Trouble, wide } from "./ui";

/** The member's own conversation with Waka. `tools` are the logos of what it can work in, and `greets` lets Waka speak first. */
export function AskPage(props: { room: Room; greets: boolean; tools: string[]; setup: Setup; onBack?: () => void; onTools: () => void; onInvite: () => void; onOpenTask?: (taskId: string) => void; onSkills: () => void }) {
  const { room } = props;
  const next = createNextStep(room);
  effect(() => { if (props.greets) untracked(room.chat.greet); });
  return (
    <Conversation room={room} testID="chat">
      <Stream room={room} next={next} onOpenTask={props.onOpenTask} foot={<If when={wide()}><SetupNote setup={props.setup} onTools={props.onTools} onInvite={props.onInvite} /></If>} />
      <Dock room={room} next={next} ideas={room.chat.loaded() && room.chat.items().length === 1 && !room.chat.sending() && !room.card() ? [t("chat.idea")] : []} onSkills={props.onSkills} />
      <Bar room={room} onBack={props.onBack} tile={<Mark mood={room.mood()} size={35} />} title="Waka" about={t("job.only_you")}>
        <Button accessibilityLabel={t("tools.tools")} onPress={props.onTools} class={`h-full flex-row items-center gap-1.5 rounded-full px-3.5 focus-visible:ring-2 focus-visible:ring-link ${barItem()}`}>
          <Logos of={props.tools.slice(0, 3)} size={20} />
          <Icon name="plus" size={20} class="tint-foreground" />
        </Button>
      </Bar>
    </Conversation>
  );
}

const asks = ({ status }: JobResult) => status === "awaiting_continuation";

/** The job's last run when it brought no result: why, or where it asks, and the way to send what it kept. */
function LastRun(props: { run: JobResult; channel: JobTask["channel"]; busy: boolean; onResend: () => void; onAsk: () => void }) {
  return (
    <Card testID="run" class="px-4 py-3">
      <Text class="text-base font-semibold leading-[22px] text-foreground">{t(props.run.problem ? "job.failed" : "job.asks")}</Text>
      <Text class="text-sm leading-5 text-muted-foreground">{runText(props.run, props.channel)}</Text>
      <If when={props.run.problem?.canResend}>
        <Text class="text-sm leading-5 text-muted-foreground">{t("run.saved")}</Text>
        <Cta small class="mt-2.5 self-start" label={t("run.resend")} disabled={props.busy} onPress={props.onResend} />
      </If>
      <If when={asks(props.run) && props.channel === "web"}><Cta small class="mt-2.5 self-start" label={t("home.ask")} onPress={props.onAsk} /></If>
    </Card>
  );
}

/** One job: what Waka did for it, when it runs, and what the member and Waka said about it. Its results can go to Slack once the team has it, and `canPost` allows channels. */
export function JobPage(props: { job: OpenJob; jobs: Jobs; acts: JobActions; requests: Requests; kept: Kept; drafts: Drafts; inSlack: boolean; canPost: boolean; onBack?: () => void; onAsk: () => void; onDoc: (doc: Doc) => void; onOpenTask?: (taskId: string) => void; onSkills: () => void; onGone: () => void }) {
  const { job, jobs, requests } = props;
  const chat = createChat(job, props.kept, () => void jobs.load());
  /** What a run of its task asks in another app, where the member can answer it here too. */
  const asked = () => requests.items().filter(({ run }) => chat.results().some((result) => result.id === run && asks(result)));
  const room = createRoom(chat, { ...requests, items: asked });
  keepDraft(room, props.drafts);
  const next = createNextStep(room);
  room.bindReader(props.onDoc);
  const live = () => jobs.find(job.id);
  /** Until the server has named a new conversation, its first message does. */
  const title = () => live()?.title ?? (job.title || chat.items().find(({ role }) => role === "user")?.text.split("\n")[0] || t("chat.new"));
  const task = () => live()?.task ?? null;
  const panel = signal<"options" | "when" | "where" | "files" | null>(null);
  const close = () => panel.set(null);
  const busy = signal(false);

  // What its task did elsewhere belongs to its story. It is read again whenever something happened.
  let known: string | null = null;
  const read = async () => {
    const detail = await jobs.read(job.id);
    // What the run asks comes together with the run.
    if (detail?.results.some(asks)) await requests.refresh();
    if (detail) chat.results.set(detail.results);
  };
  effect(() => {
    const now = live();
    if (!now?.task || now.at + now.state === known) return;
    known = now.at + now.state;
    void read();
  });

  async function resend(run: string) {
    const now = live();
    if (!now?.task || busy()) return;
    busy.set(true);
    const news = await jobs.resend(now, run);
    await read();
    busy.set(false);
    if (news) report(news);
  }

  const files = computed(() => {
    const found = new Map<string, Attachment>();
    for (const message of chat.shown()) for (const file of message.role === "user" ? message.files ?? [] : readReply(message.text).files) found.set(file.url, file);
    return [...found.values()].reverse();
  });

  const when = () => asWhen(task()?.schedule);
  const mine = () => live() !== null && !live()!.from;
  /** What the member and Waka said about a teammate's job. The server deletes that alone, and the job itself only once nothing of it is left. */
  const talk = () => !mine() && chat.items().length > 0;
  const seen = () => live() && !isPrivate(live()!) ? t("job.team_sees", { team: myTeam()?.name ?? "" }) : t("job.only_you");
  const place = () => task() ? placeText(task()!) : "";
  /** Its results can still move to the member's own Slack chat. Those that a channel reads stay with the team. */
  const canMoveToMe = () => props.inSlack && task()?.channel !== "slack" && task()?.visibility !== "org";
  const canMove = () => props.canPost || canMoveToMe();
  /** Anyone may pause a task that runs for the team. Only its creator or an admin may turn it on again. */
  const canSwitch = () => task()?.canManage || task()?.status === "active" && task()?.visibility === "org";

  /** What a list offers too, besides deleting, which this page knows more about. */
  const keeping = () => live() ? jobChoices(live()!, props.acts).filter(({ danger }) => !danger) : [];

  async function save(body: Record<string, unknown>) {
    const now = live();
    if (!now || busy()) return;
    busy.set(true);
    const saved = await jobs.change(now, body);
    busy.set(false);
    panel.set(saved ? null : "options");
  }
  const changeWhen = () => {
    if (when()) return panel.set("when");
    close();
    room.write(t("job.when_words"));
  };

  const timing = (now: JobTask) => now.status === "paused" ? t("job.paused_text", { when: taskText(now) }) : taskText(now);
  /** The latest result is a report, whose card says itself when the next one comes. */
  const reported = computed(() => { const last = chat.shown().findLast(isReport); return Boolean(last && readReport(last.text)); });
  const mayChange = (now: JobTask) => now.canManage || Boolean(canSwitch());

  const openTask = (taskId: string) => {
    if (live()?.task?.id === taskId) panel.set("options");
    else props.onOpenTask?.(taskId);
  };

  return (
    <Conversation room={room} testID="job">
      <Stream
        room={room}
        next={next}
        onOpenTask={openTask}
        run={(run) => <If when={!asks(run()) || !asked().length}><LastRun run={run()} channel={task()?.channel ?? "web"} busy={busy()} onResend={() => void resend(run().id)} onAsk={props.onAsk} /></If>}
        service={live()?.service ?? job.service}
        repeats={() => { const now = task(); return now && { text: timing(now), onChange: mayChange(now) ? () => now.canManage ? changeWhen() : panel.set("options") : undefined }; }}
        foot={
          <If when={reported() ? null : task()}>
            {(now) => (
              <View testID="schedule" class="flex-row items-center gap-2.5">
                <Icon name="clock" size={18} class="tint-muted-foreground" />
                <Text class="shrink flex-1 text-[15px] leading-5 text-muted-foreground">{timing(now())}</Text>
                <If when={mayChange(now())}><TextButton label={t("when.change")} about={t("job.schedule")} onPress={() => panel.set("options")} /></If>
              </View>
            )}
          </If>
        }
      />
      {/* Nobody has said anything in a new conversation. */}
      <Dock room={room} next={next} ideas={job.start && !chat.items().length && !chat.sending() && !live() ? [t("chat.idea")] : []} onSkills={props.onSkills} />
      <Bar
        room={room}
        onBack={props.onBack}
        tile={<ServiceTile service={live()?.service ?? job.service} size={35} />}
        title={title()}
        about={place() || seen()}
        opens={live() ? { label: t("job.options"), onPress: () => panel.set("options") } : undefined}
      >
        <If when={files().length}><IconButton icon="folder" label={t("job.files")} onPress={() => panel.set("files")} class={`h-[47px] w-[47px] ${barItem()}`} /></If>
      </Bar>

      <Panel open={panel() === "options"} title={title()} note={seen()} onClose={close}>
        <Options>
          <If when={task()}>
            {(now) => (
              <>
                <Option title={scheduleText(now().schedule)} detail={now().status === "paused" ? t("job.paused") : t("job.schedule")} action={now().canManage ? t("when.change") : undefined} disabled={!now().canManage} onPress={changeWhen} />
                <If when={mine()}><Option title={place() || t("job.here")} detail={t("job.place")} action={canMove() ? t("when.change") : undefined} disabled={!canMove()} onPress={() => panel.set("where")} /></If>
                <If when={canSwitch()}><Option title={t(now().status === "paused" ? "job.resume" : "job.pause")} disabled={busy()} onPress={() => { const current = live(); if (current) void jobs.setActive(current, now().status === "paused"); }} /></If>
              </>
            )}
          </If>
          <Each of={keeping()} key={(choice) => choice.id}>{(choice) => <Option title={choice().label} onPress={() => { close(); choice().onPress(); }} />}</Each>
          <If when={live() && (mine() || chat.loaded() && (talk() || task()?.canManage))}>
            <Option look="danger" title={t(talk() ? "job.delete_talk" : "job.delete")} disabled={busy()} onPress={() => { const current = live(); if (current) void jobs.remove(current, talk()).then((gone) => { if (gone) { props.kept.delete(job.id); props.drafts.delete(job.id); close(); props.onGone(); } }); }} />
          </If>
        </Options>
        <Trouble class="px-6 pt-3" text={jobs.unsaved()?.id === job.id && jobs.unsaved()?.text} />
      </Panel>
      <If when={when()}>{(current) => <WhenPanel open={panel() === "when"} when={current()} busy={busy()} onClose={close} onSave={(next) => void save({ schedule: asSchedule(next) })} />}</If>
      <WherePanel open={panel() === "where"} note={task() ? scheduleText(task()!.schedule) : ""} mine={canMoveToMe()} rooms={props.canPost} busy={busy()} onClose={close} onPick={(channel) => void save({ platform: "slack", channelId: channel?.id })} />
      <FilesPanel open={panel() === "files"} files={files()} onOpen={(url) => { close(); void room.visit(url); }} onClose={close} />
    </Conversation>
  );
}
