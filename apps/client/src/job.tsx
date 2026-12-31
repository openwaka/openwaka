import { batch, computed, effect, openUrl, signal, Text, untracked, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { Job, JobResult, JobTask } from "../../../packages/protocol/src/api";
import { readReport } from "../../../packages/protocol/src/morning-updates";
import { CHAT_APPS } from "../../../packages/protocol/src/run-problem";
import { createChat, type Kept } from "./chat";
import { report } from "./confirm";
import type { Doc } from "./docs";
import { keepDraft, type Drafts } from "./drafts";
import { FilesPanel, readReply, type Attachment } from "./files";
import { jobChoices, type JobActions } from "./job-menu";
import { isPrivate, placeText, runText, scheduleText, seenText, taskText, type Jobs, type OpenJob, type Unsent } from "./jobs";
import { Mark } from "./mark";
import { createNextStep } from "./next-step";
import { note } from "./notes";
import { OfferedChoices, type Choice } from "./page-parts";
import { Bar, Conversation, createRoom, Dock, isReport, Stream, TopBar, type Room } from "./room";
import type { Requests } from "./requests";
import { asSchedule, asWhen, WhenPanel, WherePanel } from "./schedule";
import { Logos, ServiceTile } from "./services";
import { SetupNote, type Setup } from "./setup";
import { barItem, Card, Cta, dense, DialogScroll, Icon, IconButton, Option, OptionGroup, Options, optionsHeight, Panel, TextButton, Trouble, wide } from "./ui";
import { wrote } from "./written";

/** The member's own conversation with Setall. `tools` are the logos of what it can work in, and `greets` lets Setall speak first. */
export function AskPage(props: { room: Room; greets: boolean; tools: string[]; setup: Setup; onBack?: () => void; onTools: () => void; onInvite: () => void; onOpenTask?: (taskId: string) => void; onSkills: () => void; onNew: () => void }) {
  const { room } = props;
  const next = createNextStep(room);
  effect(() => { if (props.greets) untracked(room.chat.greet); });
  return (
    <Conversation room={room} testID="chat">
      <Stream room={room} next={next} onOpenTask={props.onOpenTask} foot={<If when={wide()}><SetupNote setup={props.setup} onTools={props.onTools} onInvite={props.onInvite} /></If>} />
      <Dock room={room} next={next} ideas={room.chat.loaded() && room.chat.items().length === 1 && !room.chat.sending() && !room.card() ? [t("chat.idea")] : []} onSkills={props.onSkills} />
      <If
        when={dense()}
        else={
          <Bar room={room} onBack={props.onBack} tile={<Mark mood={room.mood()} size={35} />} title="Setall" about={t("job.only_you")}>
            <Button accessibilityLabel={t("tools.tools")} onPress={props.onTools} class={`h-full flex-row items-center gap-1.5 rounded-full px-3.5 focus-visible:ring-2 focus-visible:ring-link ${barItem()}`}>
              {/* What waits for the member needs the room for its words. */}
              <If when={room.mood() !== "needs"}><Logos of={props.tools.slice(0, 3)} size={20} /></If>
              <Icon name="plus" size={20} class="tint-foreground" />
            </Button>
          </Bar>
        }
      >
        <TopBar onBack={props.onBack} title={t("nav.chat")} about="" onNew={props.onNew} />
      </If>
    </Conversation>
  );
}

const asks = ({ status }: JobResult) => status === "awaiting_continuation";

/**
 * The job's last run when it brought no result: why, or where it asks, and the way to send what it kept. `news` is what came of that
 * on a phone, and `onOpen` goes to the chat app where the run asks.
 */
function LastRun(props: { run: JobResult; channel: JobTask["channel"]; busy: boolean; news: Unsent | null; onResend: () => void; onAsk: () => void; onOpen?: () => void }) {
  return (
    <Card testID="run" class={`px-4 py-3 ${dense() ? "w-full max-w-[520px]" : ""}`}>
      <Text class={`font-semibold leading-[22px] text-foreground ${dense() ? "text-[15px]" : "text-base"}`}>{t(!props.run.problem ? "job.asks" : props.run.problem.canResend ? "run.undelivered" : "run.failed")}</Text>
      <Text class="text-sm leading-5 text-muted-foreground">{runText(props.run, props.channel)}</Text>
      <If when={props.run.problem?.canResend}>
        <Text class="text-sm leading-5 text-muted-foreground">{t("run.saved")}</Text>
        <Cta small class="mt-2.5 self-start" label={t("run.resend")} disabled={dense() && props.busy} busy={!dense() && props.busy} onPress={props.onResend} />
        <If when={props.busy ? null : props.news}>
          {(news) => <If when={news().failed} else={<Text role="status" class="pt-2 text-[15px] leading-[22px] text-foreground">{news().text}</Text>}><Trouble class="pt-2" text={news().text} /></If>}
        </If>
      </If>
      <If when={asks(props.run) && props.channel === "web"}><Cta small class="mt-2.5 self-start" label={t("home.ask")} onPress={props.onAsk} /></If>
      <If when={asks(props.run) ? props.onOpen : undefined}>{(open) => <Cta small class="mt-2.5 self-start" label={t("apps.open_app", { app: CHAT_APPS[props.channel as Exclude<JobTask["channel"], "web">] })} onPress={() => open()()} />}</If>
    </Card>
  );
}

/**
 * One job: what Setall did for it, when it runs, and what the member and Setall said about it. Its results can go to Slack once the team
 * has it, and `canPost` allows channels. `chatIn` is where the member's chat with Setall in another app opens.
 */
export function JobPage(props: { job: OpenJob; jobs: Jobs; acts: JobActions; requests: Requests; kept: Kept; drafts: Drafts; inSlack: boolean; canPost: boolean; chatIn: (channel: JobTask["channel"]) => string | null | undefined; onBack?: () => void; onAsk: () => void; onDoc: (doc: Doc) => void; onOpenTask?: (taskId: string) => void; onSkills: () => void; onNew: () => void; onGone: () => void }) {
  const { job, jobs, requests } = props;
  const chat = createChat(job, props.kept, () => void jobs.load());
  /** What a run of its task asks in another app, where the member can answer it here too. */
  const asked = () => requests.items().filter(({ run }) => chat.results().some((result) => result.id === run && asks(result)));
  const room = createRoom(chat, { ...requests, items: asked });
  keepDraft(room, props.kept, props.drafts);
  const next = createNextStep(room);
  room.bindReader(props.onDoc);
  const live = () => jobs.find(job.id);
  /** Until the server has named a new conversation, its first message does. */
  const title = () => live()?.title ?? (job.title || chat.items().find(({ role }) => role === "user")?.text.split("\n")[0] || t("chat.new"));
  const task = () => live()?.task ?? null;
  const panel = signal<"options" | "when" | "where" | "files" | null>(null);
  const close = () => panel.set(null);
  const busy = signal(false);
  /** What came of sending a run's result again, when it did not arrive. A computer says it in passing. */
  const resent = signal<(Unsent & { run: string }) | null>(null);
  /** Why the server did not do what the member asked for in an open panel. It stands there for as long as that is open. */
  const refused = signal<string | null>(null);
  effect(() => { panel(); untracked(() => refused.set(null)); });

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
    batch(() => { busy.set(true); resent.set(null); });
    const news = await jobs.resend(now, run);
    await read();
    busy.set(false);
    if (!news) return;
    if (dense()) return report(news.text);
    // Its card can be gone by now.
    if (chat.results().some(({ id, problem }) => id === run && problem?.canResend)) resent.set({ ...news, run });
    else void note(news.text, { kind: news.failed ? "error" : "info" });
  }

  const files = computed(() => {
    const found = new Map<string, Attachment>();
    for (const message of chat.shown()) for (const file of message.role === "user" ? message.files ?? [] : readReply(message.text).files) found.set(file.url, file);
    return [...found.values()].reverse();
  });

  const when = () => asWhen(task()?.schedule);
  /** The channel that has the results now. Without a name it can also be one that the server cannot name, so nothing is marked then. */
  const here = () => { const now = task(); return now?.channel === "slack" ? now.room ?? undefined : undefined; };
  const mine = () => live() !== null && !live()!.from;
  /** What the member and Setall said about a teammate's job. The server deletes that alone, and the job itself only once nothing of it is left. */
  const talk = () => !mine() && chat.items().length > 0;
  const seen = () => seenText(live());
  const place = () => task() ? placeText(task()!) : "";
  /** Its results can still move to the member's own Slack chat. Those that a channel reads stay with the team. */
  const canMoveToMe = () => props.inSlack && task()?.channel !== "slack" && task()?.visibility !== "org";
  const canMove = () => props.canPost || canMoveToMe();
  /** Anyone may pause a task that runs for the team. Only its creator or an admin may turn it on again. */
  const canSwitch = () => task()?.canManage || task()?.status === "active" && task()?.visibility === "org";

  /** What a list offers too, besides deleting, which this page knows more about. */
  const keeping = () => live() ? jobChoices(live()!, props.acts).filter(({ danger }) => !danger) : [];
  /** A new time also turns a paused task on again, and the button says so. */
  const resumes = () => task()?.status === "paused";

  async function save(body: Record<string, unknown>) {
    const now = live();
    if (!now || busy()) return;
    batch(() => { busy.set(true); refused.set(null); });
    const saved = await jobs.change(now, body);
    busy.set(false);
    if (saved) close();
    else refused.set(jobs.unsaved()?.text ?? null);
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
  /** What Change does wherever the time stands: it asks for another one. Who may only pause the task finds that in its options. */
  const changeTime = () => task()?.canManage ? changeWhen() : panel.set("options");

  const change = (now: Job) => jobs.setActive(now, now.task!.status === "paused");
  /** The server deletes nothing before the member has said yes. */
  const mayDelete = () => live() !== null && (mine() || chat.loaded() && (talk() || Boolean(task()?.canManage)));
  async function erase() {
    const now = live();
    if (!now) return;
    refused.set(null);
    if (!await jobs.remove(now, talk())) return refused.set(jobs.unsaved()?.text ?? null);
    props.kept.delete(job.id);
    props.drafts.delete(job.id);
    wrote();
    close();
    props.onGone();
  }
  /** A menu goes away at once, so what the server refused is said elsewhere than in the options. */
  const telling = (act: () => Promise<unknown>) => () => void act().then(() => { const failed = jobs.unsaved(); if (failed?.id === job.id) report(failed.text); });
  const switching = (): Choice[] => {
    const now = live();
    return now && canSwitch() ? [{ id: "switch", label: t(task()?.status === "paused" ? "job.resume" : "job.pause"), onPress: telling(() => change(now)) }] : [];
  };
  const choices = (): Choice[] => {
    if (!live()) return [];
    const about: Choice[] = [
      ...(task()?.canManage ? [{ id: "when", label: t("job.schedule"), onPress: changeWhen }] : []),
      ...(task() && mine() && canMove() ? [{ id: "where", label: t("job.place"), onPress: () => panel.set("where") }] : []),
      ...switching(),
    ];
    return [
      ...about, ...keeping().map((choice, at) => ({ ...choice, apart: at === 0 })),
      ...(mayDelete() ? [{ id: "delete", label: t(talk() ? "job.delete_talk" : "job.delete"), danger: true, onPress: telling(erase) }] : []),
    ];
  };

  /** The chat app where a run asks, if this app knows the way there. */
  const opens = () => {
    const url = !dense() && task() && task()!.channel !== "web" ? props.chatIn(task()!.channel) : null;
    return url ? () => void openUrl(url) : undefined;
  };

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
        run={(run) => <If when={!asks(run()) || !asked().length}><LastRun run={run()} channel={task()?.channel ?? "web"} busy={busy()} news={resent()?.run === run().id ? resent() : null} onResend={() => void resend(run().id)} onAsk={props.onAsk} onOpen={opens()} /></If>}
        service={live()?.service ?? job.service}
        repeats={() => { const now = task(); return now && { text: timing(now), onChange: mayChange(now) ? changeTime : undefined }; }}
        foot={
          <If when={reported() ? null : task()}>
            {(now) => (
              // Without any message over it, it would touch the bar of a phone.
              <View testID="schedule" class={`flex-row items-center gap-2.5 ${dense() || chat.shown().length ? "" : "pt-4"}`}>
                <Icon name="clock" size={dense() ? 16 : 18} class="tint-muted-foreground" />
                <Text class={`shrink flex-1 leading-5 text-muted-foreground ${dense() ? "text-[13px]" : "text-[15px]"}`}>{timing(now())}</Text>
                <If when={mayChange(now())}><TextButton label={t("when.change")} about={t("job.schedule")} onPress={changeTime} /></If>
              </View>
            )}
          </If>
        }
      />
      {/* Nobody has said anything in a new conversation. */}
      <Dock room={room} next={next} ideas={job.start && !chat.items().length && !chat.sending() && !live() ? [t("chat.idea")] : []} onSkills={props.onSkills} />
      <If
        when={dense()}
        else={
          <Bar
            room={room}
            onBack={props.onBack}
            tile={<ServiceTile service={live()?.service ?? job.service} size={35} />}
            title={title()}
            about={seen()}
            opens={live() ? { label: t("job.options"), onPress: () => panel.set("options") } : undefined}
          >
            <If when={files().length}><IconButton icon="folder" label={t("job.files")} onPress={() => panel.set("files")} class={`h-[47px] w-[47px] ${barItem()}`} /></If>
          </Bar>
        }
      >
        {/* Only what others can see needs a word there. */}
        <TopBar onBack={props.onBack} title={title()} about={live() && !isPrivate(live()!) ? seen() : place()} choices={choices()} onNew={live() || chat.items().length ? props.onNew : undefined}>
          <If when={files().length}><IconButton below="end" testID="bar-files" icon="folder" label={t("job.files")} onPress={() => panel.set("files")} /></If>
        </TopBar>
      </If>

      <Panel open={panel() === "options"} title={title()} note={seen()} onClose={close}>
        <DialogScroll tall={optionsHeight()}>
          <Options>
            <If when={task()}>
              {(now) => (
                <OptionGroup>
                  <Option at={0} title={scheduleText(now().schedule)} detail={now().status === "paused" ? t("job.paused") : t("job.schedule")} action={now().canManage ? t("when.change") : undefined} onPress={now().canManage ? changeWhen : undefined} />
                  <If when={mine()}><Option at={1} title={place() || t("job.here")} detail={t("job.place")} action={canMove() ? t("when.change") : undefined} onPress={canMove() ? () => panel.set("where") : undefined} /></If>
                </OptionGroup>
              )}
            </If>
            <OfferedChoices of={[...switching(), ...keeping()]} onClose={close} />
            <If when={mayDelete()}><OptionGroup><Option at={0} look="danger" title={t(talk() ? "job.delete_talk" : "job.delete")} disabled={busy()} onPress={() => void erase()} /></OptionGroup></If>
          </Options>
        </DialogScroll>
        <Trouble class="px-6 pt-3" text={refused()} />
      </Panel>
      <If when={when()}>{(current) => <WhenPanel open={panel() === "when"} name={title()} when={current()} resumes={resumes()} busy={busy()} trouble={refused()} onClose={close} onSave={(next) => void save({ schedule: asSchedule(next), ...(resumes() && { status: "active" }) })} />}</If>
      <WherePanel open={panel() === "where"} note={title()} now={here()} app={task()?.channel === "web" ? t("job.here") : undefined} mine={canMoveToMe()} rooms={props.canPost} busy={busy()} trouble={refused()} onClose={close} onPick={(channel) => void save({ platform: "slack", channelId: channel?.id })} />
      <FilesPanel open={panel() === "files"} files={files()} onOpen={(url) => { close(); void room.visit(url); }} onClose={close} />
    </Conversation>
  );
}
