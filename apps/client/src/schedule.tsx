import { batch, Scroll, signal, Text, untracked, View, windowSize, type ScrollRef } from "nsh";
import { Button, Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Field, FieldLabel, Spinner, TimeField, ToggleGroup, ToggleGroupItem } from "nsh-ui";

import type { SlackChannel, SlackChannels, TaskSchedule } from "../../../packages/protocol/src/api";
import { Clock, MINUTES, timeParts, two } from "./clock";
import { dayName, halfText, scheduleText, timeText } from "./jobs";
import { Form } from "./page-parts";
import { get, teamPath } from "./session";
import { android, Blank, Cta, dense, DialogScroll, Icon, onOpening, Option, Panel, panelHeight, SearchField, TextButton, Trouble, Waiting } from "./ui";

/** The days and the time of a repeating task. Weekdays run from 1, Monday, to 7. */
export type When = { time: string; weekdays: number[] };

export const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
export const asSchedule = (when: When): TaskSchedule => ({ kind: "weekly", ...when });
/** The days and time of a task that repeats by the week. Null for the others, which change in words. */
export const asWhen = (schedule: TaskSchedule | null | undefined): When | null =>
  schedule?.kind === "weekly" && schedule.time ? { time: schedule.time, weekdays: schedule.weekdays ?? EVERY_DAY } : null;

/** How tall a row of the wheel is, and how many show. */
const ROW = 43;
const ROWS = 5;

/** One wheel of values. The one in the middle counts. */
function Wheel(props: { label: string; values: { value: number; text: string }[]; value: number; onChange: (value: number) => void }) {
  let scroll: ScrollRef | undefined;
  const place = (value: number) => Math.max(0, props.values.findIndex((item) => item.value === value));
  const start = place(props.value);
  const at = signal(start);
  const settle = (index: number) => {
    const next = props.values[Math.max(0, Math.min(props.values.length - 1, index))]!;
    if (place(next.value) === at()) return;
    at.set(place(next.value));
    Haptics.selection();
    props.onChange(next.value);
  };
  const move = (index: number) => scroll?.scrollTo({ y: Math.max(0, Math.min(props.values.length - 1, index)) * ROW, animated: true });
  return (
    <View
      class="flex-1"
      accessible
      role="adjustable"
      accessibilityLabel={props.label}
      accessibilityValue={{ text: props.values[at()]?.text }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ actionName }) => move(at() + (actionName === "increment" ? 1 : -1))}
    >
      <Scroll
        ref={(ref) => { scroll = ref; }}
        style={{ height: ROW * ROWS }}
        contentStyle={{ paddingVertical: ROW * 2 }}
        contentOffset={{ x: 0, y: start * ROW }}
        snapToInterval={ROW}
        decelerationRate="fast"
        scrollbar={false}
        onScroll={({ offset }) => settle(Math.round(offset.y / ROW))}
      >
        <Each of={props.values} key="index">
          {(item, index) => {
            const far = () => Math.abs(index() - at());
            return (
              <Button accessibilityElementsHidden onPress={() => move(index())} class="items-center justify-center" style={{ height: ROW }}>
                <Text maxFontSizeMultiplier={1.2} class={far() === 0 ? "text-[22px] font-semibold text-foreground" : far() === 1 ? "text-lg text-muted-foreground" : "text-base text-muted-foreground/70"}>{item().text}</Text>
              </Button>
            );
          }}
        </Each>
      </Scroll>
    </View>
  );
}

/** Wheels for a time of the day, as the person's device counts the hours. */
function TimeWheels(props: { time: string; onChange: (time: string) => void }) {
  const { now, half, set } = timeParts(props);
  const { hour, minute } = untracked(now);
  // A time that Setall set to the minute keeps its place on the wheel.
  const minutes = MINUTES.includes(minute) ? MINUTES : [...MINUTES, minute].sort((a, b) => a - b);
  const hours = half ? Array.from({ length: 12 }, (_, index) => ({ value: index, text: String(index || 12) })) : Array.from({ length: 24 }, (_, value) => ({ value, text: two(value) }));
  return (
    <View class="px-4">
      <View class="absolute inset-x-4 rounded-[14px] bg-muted" style={{ top: ROW * 2, height: ROW }} />
      <View class="flex-row">
        <Wheel label={t("when.hour")} values={hours} value={half ? hour % 12 : hour} onChange={(value) => set({ hour: half ? value + (now().hour >= 12 ? 12 : 0) : value })} />
        <Wheel label={t("when.minute")} values={minutes.map((value) => ({ value, text: two(value) }))} value={minute} onChange={(value) => set({ minute: value })} />
        <If when={half}>
          <Wheel label={t("when.half")} values={[0, 12].map((value) => ({ value, text: halfText(value) }))} value={hour >= 12 ? 12 : 0} onChange={(value) => set({ hour: now().hour % 12 + value })} />
        </If>
      </View>
    </View>
  );
}

/** A time of the day for a keyboard. */
export const TimeInput = (props: { value: string; onChange: (time: string) => void }) => (
  <View>
    <TimeField class="w-full" testID="time" accessibilityLabel={t("tasks.time")} value={props.value} onChange={({ value }) => props.onChange(value.slice(0, 5))} />
    <View class="pointer-events-none absolute inset-y-0 right-3 justify-center"><Icon name="clock" size={16} class="tint-foreground" /></View>
  </View>
);

/** When a task runs, in the words that go before its time. */
function daysText(days: number[]) {
  if (days.length === 7) return t("when.daily");
  if (days.join() === "1,2,3,4,5") return t("when.weekdays");
  return t("when.on", { days: days.map((day) => dayName(day, days.length > 1 ? "short" : "long")).join(t("common.list")) });
}

/**
 * Asks for the days and the time of what is called `name`. With `onOff` it can also pause it, and where a new time `resumes` it,
 * the button says so. A computer has a field for the time, a phone wheels or a clock.
 */
export function WhenPanel(props: { open: boolean; name?: string; when: When; resumes?: boolean; busy?: boolean; trouble?: string | null; onClose: () => void; onSave: (when: When) => void; onOff?: () => void }) {
  const days = signal(props.when.weekdays);
  const time = signal(props.when.time);
  onOpening(() => props.open, () => batch(() => { days.set(props.when.weekdays); time.set(props.when.time); }));
  const flip = (day: number) => {
    Haptics.selection();
    days.update((current) => current.includes(day) ? current.length > 1 ? current.filter((other) => other !== day) : current : [...current, day].sort((a, b) => a - b));
  };
  const save = () => props.onSave({ time: time(), weekdays: days() });
  const week = () => (
    <View class="flex-row justify-between">
      <Each of={EVERY_DAY}>
        {(day) => {
          const on = () => days().includes(day());
          return (
            <Button role="checkbox" accessibilityState={{ checked: on() }} accessibilityLabel={dayName(day())} onPress={() => flip(day())} hitSlop={3} class={`h-10 w-10 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-link ${on() ? "bg-pale" : "bg-muted active:bg-accent"}`}>
              <Text maxFontSizeMultiplier={1.1} class={`text-[15px] font-semibold ${on() ? "text-link" : "text-muted-foreground"}`}>{dayName(day(), "narrow")}</Text>
            </Button>
          );
        }}
      </Each>
    </View>
  );
  const fields = () => (
    <Panel open={props.open} title={props.name ?? t("tasks.when")} note={scheduleText(asSchedule({ time: time(), weekdays: days() }))} onClose={props.onClose}>
      <Form
        action={t(props.resumes ? "when.resume" : "tasks.save")} ready busy={props.busy} aside={props.onOff && { label: t("when.off"), onPress: props.onOff }}
        onAction={save} onClose={props.onClose}
      >
        <Field>
          <FieldLabel>{t("when.days")}</FieldLabel>
          <ToggleGroup multiple class="w-full" variant="outline" accessibilityLabel={t("when.days")} value={days().map(String)} onChange={({ value }) => { if (value.length) days.set(value.map(Number).sort((a, b) => a - b)); }}>
            <Each of={EVERY_DAY}>{(day) => <ToggleGroupItem value={String(day())} accessibilityLabel={dayName(day())} class={`flex-1 ${days().includes(day()) ? "bg-pale hover:bg-pale/80 active:bg-pale/80" : ""}`} labelClass={days().includes(day()) ? "text-link" : "text-muted-foreground"}>{dayName(day(), "short")}</ToggleGroupItem>}</Each>
          </ToggleGroup>
        </Field>
        <Field><FieldLabel>{t("tasks.time")}</FieldLabel><TimeInput value={time()} onChange={time.set} /></Field>
        <Trouble text={props.trouble} />
      </Form>
    </Panel>
  );
  return (
    <If
      when={android()}
      else={
        <If
          when={dense()}
          else={
            <Panel open={props.open} title={daysText(days())} onClose={props.onClose}>
              <View class="px-6 pb-3 pt-4">{week()}</View>
              <TimeWheels time={props.when.time} onChange={time.set} />
              <View class="gap-1 px-4 pt-3">
                <Trouble class="px-2 pb-1" text={props.trouble} />
                <Cta label={t(props.resumes ? "when.save_resume" : "when.save", { time: timeText(time()) })} busy={props.busy} onPress={save} />
                <If when={props.onOff}>{(off) => <Cta look="plain" label={t("when.off")} disabled={props.busy} onPress={() => off()()} />}</If>
              </View>
            </Panel>
          }
        >
          {fields()}
        </If>
      }
    >
      <Dialog
        open={props.open}
        onOpenChange={({ open }) => { if (!open) props.onClose(); }}
        animation="fade"
        accessibilityLabel={daysText(days())}
        class="m-auto w-[340px] max-w-full overflow-hidden rounded-[28px] bg-card"
        backdropClass="bg-black/40"
        android={{ statusBarTranslucent: true }}
      >
        <Scroll style={{ maxHeight: windowSize().height - 64 }} contentClass="gap-5 px-[22px] pb-3 pt-6">
          <Text role="header" class="text-base font-semibold leading-[22px] text-muted-foreground">{daysText(days())}</Text>
          {week()}
          <Clock time={props.when.time} onChange={time.set} />
          <Trouble text={props.trouble} />
          <View class="min-h-12 flex-row flex-wrap items-center gap-x-7">
            <View class="flex-1 items-start"><If when={props.onOff}>{(off) => <TextButton label={t("when.off")} disabled={props.busy} onPress={() => off()()} />}</If></View>
            <TextButton label={t("common.cancel")} onPress={props.onClose} />
            <TextButton label={t(props.resumes ? "when.resume" : "common.ok")} busy={props.busy} onPress={save} />
          </View>
        </Scroll>
      </Dialog>
    </If>
  );
}

/** How many channels show without a search. */
const FEW = 6;

/**
 * Asks where in Slack the results go. `mine` offers the member's own chat with Setall, which is null, and `rooms` the channels. `now` is
 * where they go already: the name of a channel, or null for that chat. `app` names this app instead, while they stay here. `note` says
 * what this is about.
 */
export function WherePanel(props: { open: boolean; note: string; now?: string | null; app?: string; mine: boolean; rooms: boolean; busy?: boolean; trouble?: string | null; onClose: () => void; onPick: (channel: SlackChannel | null) => void }) {
  const channels = signal<SlackChannel[] | null>(null);
  const failed = signal(false);
  const query = signal("");
  /** The one that was pressed, by its ID. Empty for the member's own chat. */
  const picked = signal<string | null>(null);
  async function load() {
    failed.set(false);
    const list = await teamPath("channels/slack/join").then((path) => get<SlackChannels>(path)).catch(() => null);
    // Rooms shared with other companies are an admin's deliberate choice in the console.
    if (list && !list.missingScope) channels.set(list.channels.filter((channel) => !channel.isExternal).sort((a, b) => Number(b.isMember) - Number(a.isMember) || (b.people ?? 0) - (a.people ?? 0)));
    else failed.set(true);
  }
  onOpening(() => props.open, () => { batch(() => { query.set(""); picked.set(null); }); if (props.rooms) void load(); });
  const found = () => channels()?.filter(({ name }) => name.toLowerCase().includes(query().trim().replace(/^#/, "").toLowerCase())) ?? [];
  const size = (channel: SlackChannel) => channel.people === null ? undefined : t(channel.people === 1 ? "where.person" : "where.people", { count: channel.people });
  /** One place, with a mark on the one that has them now, and on the pressed one while Setall is at it. */
  const place = (id: string, title: string, detail: string | undefined, now: boolean, channel: SlackChannel | null) => (
    <Option
      title={title} detail={detail} selected={now}
      end={<If when={props.busy && picked() === id} else={<If when={now}><Icon name="check" size={dense() ? 16 : 20} class="tint-link" /></If>}><Spinner testID="placing" size="sm" /></If>}
      onPress={() => {
        if (props.busy) return;
        if (now) return props.onClose();
        picked.set(id);
        props.onPick(channel);
      }}
    />
  );
  return (
    <Panel open={props.open} title={t("where.title")} note={props.note} onClose={props.onClose}>
      <If when={(channels()?.length ?? 0) > FEW}><View class={dense() ? "px-5 pt-4" : "px-4 pt-4"}><SearchField label={t("where.search")} value={query()} onChange={query.set} class={dense() ? "" : "h-12"} /></View></If>
      <DialogScroll tall={panelHeight()} class={dense() ? "gap-2 px-5 pb-1 pt-4" : "gap-2.5 px-4 pt-4"}>
        <If when={dense() || query().trim() ? null : props.app}>{(app) => <Option title={app()} selected end={<Icon name="check" size={20} class="tint-link" />} onPress={props.onClose} />}</If>
        <If when={(props.mine || props.now === null) && !query().trim()}>{place("", t("where.me"), t("where.me_about"), props.now === null, null)}</If>
        <If when={props.rooms}>
          <If when={channels()} else={<If when={failed()} else={<Waiting class="px-2 py-4" />}><Blank text={t("where.failed")} onRetry={() => void load()} /></If>}>
            <Each of={found()} key={(channel) => channel.id}>
              {(channel) => place(channel().id, `#${channel().name}`, size(channel()), props.now === channel().name, channel())}
            </Each>
            <Text class={`select-text pt-1 text-muted-foreground ${dense() ? "text-[13px] leading-[18px]" : "px-2 text-sm leading-5"}`}>{t("apps.channels_private")}</Text>
          </If>
        </If>
      </DialogScroll>
      <Trouble class={dense() ? "px-5 pt-3" : "px-6 pt-3"} text={props.trouble} />
      {/* The server moves a task to Slack, and none back. */}
      <If when={!dense()}><Text class="text-pretty px-6 pt-3 text-sm leading-5 text-muted-foreground">{t("where.one_way")}</Text></If>
    </Panel>
  );
}
