import { computed, effect, signal, Text, untracked, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import { createChat, type Kept } from "./chat";
import type { Doc } from "./docs";
import { FilesPanel, readReply, type Attachment } from "./files";
import { isPrivate, placeText, scheduleText, taskText, type Jobs, type OpenJob } from "./jobs";
import { Bar, createRoom, Dock, Stream, type Room } from "./room";
import { asSchedule, EVERY_DAY, WhenPanel, WherePanel, type When } from "./schedule";
import { Logos, ServiceTile } from "./services";
import { myTeam } from "./session";
import { FLOATS, Icon, IconButton, Mark, Option, Options, Panel, TextButton, Trouble } from "./ui";

/** The member's own conversation with Waka. `tools` are the logos of what it can work in, and `greets` lets Waka speak first. */
export function AskPage(props: { room: Room; greets: boolean; tools: string[]; onBack?: () => void; onTools: () => void }) {
  const { room } = props;
  effect(() => { if (props.greets) untracked(room.chat.greet); });
  return (
    <View testID="chat" class="flex-1 bg-card pb-[env(keyboard-inset-height)]">
      <Stream room={room} />
      <Dock room={room} ideas={room.chat.loaded() && room.chat.items().length === 1 && !room.chat.sending() && !room.card() ? [t("chat.idea")] : []} />
      <Bar room={room} onBack={props.onBack} tile={<Mark mood={room.mood()} size={35} />} title="Waka" about={t("job.only_you")}>
        <Button accessibilityLabel={t("tools.tools")} onPress={props.onTools} class={`h-full flex-row items-center gap-1.5 rounded-full px-3.5 focus-visible:ring-2 focus-visible:ring-link ${FLOATS}`}>
          <Logos of={props.tools.slice(0, 3)} size={20} />
          <Icon name="plus" size={20} class="tint-foreground" />
        </Button>
      </Bar>
    </View>
  );
}

/** One job: what Waka did for it, when it runs, and what the member and Waka said about it. */
export function JobPage(props: { job: OpenJob; jobs: Jobs; kept: Kept; canPost: boolean; onBack?: () => void; onDoc: (doc: Doc) => void; onGone: () => void }) {
  const { job, jobs } = props;
  const chat = createChat(job, props.kept, () => void jobs.load());
  const room = createRoom(chat);
  room.bindReader(props.onDoc);
  const live = () => jobs.find(job.id);
  const task = () => live()?.task ?? null;
  const panel = signal<"options" | "when" | "where" | "files" | null>(null);
  const close = () => panel.set(null);
  const busy = signal(false);

  // What its task sent elsewhere belongs to its story. It is read again whenever something happened.
  let read: string | null = null;
  effect(() => {
    const now = live();
    if (!now?.task || now.at === read) return;
    read = now.at;
    void jobs.read(job.id).then((detail) => { if (detail) chat.results.set(detail.results); });
  });

  const files = computed(() => {
    const found = new Map<string, Attachment>();
    for (const message of chat.shown()) for (const file of message.role === "user" ? message.files ?? [] : readReply(message.text).files) found.set(file.url, file);
    return [...found.values()].reverse();
  });

  /** The days and time of a task that repeats by the week. Others change in words. */
  const when = (): When | null => {
    const schedule = task()?.schedule;
    return schedule?.kind === "weekly" && schedule.time ? { time: schedule.time, weekdays: schedule.weekdays ?? EVERY_DAY } : null;
  };
  const mine = () => live() !== null && !live()!.from;
  const seen = () => live() && !isPrivate(live()!) ? t("job.team_sees", { team: myTeam()?.name ?? "" }) : t("job.only_you");
  const place = () => task() ? placeText(task()!) : "";
  /** Anyone may pause a task that runs for the team. Only its creator or an admin may turn it on again. */
  const canSwitch = () => task()?.canManage || task()?.status === "active" && task()?.visibility === "org";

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

  return (
    <View testID="job" class="flex-1 bg-card pb-[env(keyboard-inset-height)]">
      <Stream
        room={room}
        foot={
          <If when={task()}>
            {(now) => (
              <View testID="schedule" class="flex-row items-center gap-2.5">
                <Icon name="clock" size={18} class="tint-muted-foreground" />
                <Text class="shrink flex-1 text-[15px] leading-5 text-muted-foreground">{now().status === "paused" ? t("job.paused_text", { when: taskText(now()) }) : taskText(now())}</Text>
                <If when={now().canManage || canSwitch()}><TextButton label={t("when.change")} about={t("job.schedule")} onPress={() => panel.set("options")} /></If>
              </View>
            )}
          </If>
        }
      />
      <Dock room={room} />
      <Bar
        room={room}
        onBack={props.onBack}
        tile={<ServiceTile service={live()?.service ?? job.service} size={35} />}
        title={live()?.title ?? job.title}
        about={place() || seen()}
        opens={live() ? { label: t("job.options"), onPress: () => panel.set("options") } : undefined}
      >
        <If when={files().length}><IconButton icon="folder" label={t("job.files")} onPress={() => panel.set("files")} class={`h-[47px] w-[47px] ${FLOATS}`} /></If>
      </Bar>

      <Panel open={panel() === "options"} title={live()?.title ?? job.title} note={seen()} onClose={close}>
        <Options>
          <If when={task()}>
            {(now) => (
              <>
                <Option title={scheduleText(now().schedule)} detail={now().status === "paused" ? t("job.paused") : t("job.schedule")} action={now().canManage ? t("when.change") : undefined} disabled={!now().canManage} onPress={changeWhen} />
                <If when={mine()}><Option title={place() || t("job.here")} detail={t("job.place")} action={props.canPost ? t("when.change") : undefined} disabled={!props.canPost} onPress={() => panel.set("where")} /></If>
                <If when={canSwitch()}><Option title={t(now().status === "paused" ? "job.resume" : "job.pause")} disabled={busy()} onPress={() => { const current = live(); if (current) void jobs.setActive(current, now().status === "paused"); }} /></If>
              </>
            )}
          </If>
          <If when={live() && (mine() || task()?.canManage)}>
            <Option look="danger" title={t("job.delete")} disabled={busy()} onPress={() => { const current = live(); if (current) void jobs.remove(current).then((gone) => { if (gone) { close(); props.onGone(); } }); }} />
          </If>
        </Options>
        <Trouble class="px-6 pt-3" text={jobs.unsaved()?.id === job.id && jobs.unsaved()?.text} />
      </Panel>
      <If when={when()}>{(current) => <WhenPanel open={panel() === "when"} when={current()} busy={busy()} onClose={close} onSave={(next) => void save({ schedule: asSchedule(next) })} />}</If>
      <WherePanel open={panel() === "where"} note={task() ? scheduleText(task()!.schedule) : ""} busy={busy()} onClose={close} onPick={(channel) => void save({ platform: "slack", channelId: channel.id })} />
      <FilesPanel open={panel() === "files"} files={files()} onOpen={(url) => { close(); void room.visit(url); }} onClose={close} />
    </View>
  );
}
