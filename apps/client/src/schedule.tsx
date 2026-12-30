import { batch, Scroll, signal, Text, untracked, View, windowSize, type ScrollRef } from "nsh";
import { Button, Dialog } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { SlackChannel, SlackChannels, TaskSchedule } from "../../../packages/protocol/src/api";
import { Clock, MINUTES, timeParts, two } from "./clock";
import { dayName, halfText, timeText } from "./jobs";
import { Act, Entry, Find, Labeled, lined, Listing, Modal, TimeInput } from "./page-parts";
import { get, teamPath } from "./session";
import { android, Blank, Cta, onOpening, Option, Panel, panelHeight, SearchField, TextButton, Waiting, wide } from "./ui";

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
  // A time that Waka set to the minute keeps its place on the wheel.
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

/** A time of the day for a finger: wheels, or Android's clock. */
export const TouchTime = (props: { time: string; onChange: (time: string) => void }) => (
  <If when={android()} else={<TimeWheels time={props.time} onChange={props.onChange} />}><Clock time={props.time} onChange={props.onChange} /></If>
);

/** When a task runs, in the words that go before its time. */
function daysText(days: number[]) {
  if (days.length === 7) return t("when.daily");
  if (days.join() === "1,2,3,4,5") return t("when.weekdays");
  return t("when.on", { days: days.map((day) => dayName(day, days.length > 1 ? "short" : "long")).join(t("common.list")) });
}

/** Asks for the days and the time. With `onOff` it can also end them. A wide window has a field for the time, a phone wheels or a clock. */
export function WhenPanel(props: { open: boolean; when: When; busy?: boolean; onClose: () => void; onSave: (when: When) => void; onOff?: () => void }) {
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
  const beside = () => (
    <Modal
      open={props.open}
      title={daysText(days())}
      width={420}
      onClose={props.onClose}
      foot={
        <>
          <If when={props.onOff}>{(off) => <><Act look="danger" label={t("when.off")} disabled={props.busy} onPress={() => off()()} /><View class="flex-1" /></>}</If>
          <Act label={t("common.cancel")} onPress={props.onClose} />
          <Act look="solid" label={t("when.save", { time: timeText(time()) })} disabled={props.busy} onPress={save} />
        </>
      }
    >
      <View class="gap-4 pt-1">
        {week()}
        <Labeled label={t("tasks.time")}><TimeInput label={t("tasks.time")} value={time()} onChange={time.set} /></Labeled>
      </View>
    </Modal>
  );
  return (
    <If
      when={android()}
      else={
        <If
          when={wide()}
          else={
            <Panel open={props.open} title={daysText(days())} onClose={props.onClose}>
              <View class="px-6 pb-3 pt-4">{week()}</View>
              <TimeWheels time={props.when.time} onChange={time.set} />
              <View class="gap-1 px-4 pt-3">
                <Cta label={t("when.save", { time: timeText(time()) })} disabled={props.busy} onPress={save} />
                <If when={props.onOff}>{(off) => <Cta look="plain" label={t("when.off")} disabled={props.busy} onPress={() => off()()} />}</If>
              </View>
            </Panel>
          }
        >
          {beside()}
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
          <View class="min-h-12 flex-row items-center gap-7">
            <View class="flex-1 items-start"><If when={props.onOff}>{(off) => <TextButton label={t("when.off")} disabled={props.busy} onPress={() => off()()} />}</If></View>
            <TextButton label={t("common.cancel")} onPress={props.onClose} />
            <TextButton label={t("common.ok")} disabled={props.busy} onPress={save} />
          </View>
        </Scroll>
      </Dialog>
    </If>
  );
}

/** How many channels show without a search. */
const FEW = 6;

/** Asks where in Slack the results go. `mine` offers the member's own chat with Waka, which is null, and `rooms` the channels. `note` says when they arrive. */
export function WherePanel(props: { open: boolean; note: string; mine: boolean; rooms: boolean; busy?: boolean; onClose: () => void; onPick: (channel: SlackChannel | null) => void }) {
  const channels = signal<SlackChannel[] | null>(null);
  const failed = signal(false);
  const query = signal("");
  async function load() {
    failed.set(false);
    const list = await teamPath("channels/slack/join").then((path) => get<SlackChannels>(path)).catch(() => null);
    // Rooms shared with other companies are an admin's deliberate choice in the console.
    if (list && !list.missingScope) channels.set(list.channels.filter((channel) => !channel.isExternal).sort((a, b) => Number(b.isMember) - Number(a.isMember) || (b.people ?? 0) - (a.people ?? 0)));
    else failed.set(true);
  }
  onOpening(() => props.open, () => { query.set(""); if (props.rooms) void load(); });
  const found = () => channels()?.filter(({ name }) => name.toLowerCase().includes(query().trim().replace(/^#/, "").toLowerCase())) ?? [];
  const size = (channel: SlackChannel) => channel.people === null ? undefined : t(channel.people === 1 ? "where.person" : "where.people", { count: channel.people });
  const beside = () => (
    <Modal open={props.open} title={t("where.title")} note={props.note} width={440} onClose={props.onClose}>
      <View class="gap-3">
        <If when={props.mine && !query().trim()}><Listing><Entry title={t("where.me")} detail={t("where.me_about")} disabled={props.busy} onPress={() => props.onPick(null)} /></Listing></If>
        <If when={(channels()?.length ?? 0) > FEW}><Find label={t("where.search")} value={query()} onChange={query.set} /></If>
        <If when={props.rooms}>
          <If when={channels()} else={<If when={failed()} else={<Waiting class="px-2 py-4" />}><Blank text={t("where.failed")} onRetry={() => void load()} /></If>}>
            <If when={found().length}>
              <Listing>
                <Scroll style={{ maxHeight: 312 }} keyboardShouldPersistTaps="handled">
                  <Each of={found()} key={(channel) => channel.id}>
                    {(channel, index) => <Entry class={lined(index())} title={`#${channel().name}`} detail={size(channel())} disabled={props.busy} onPress={() => props.onPick(channel())} />}
                  </Each>
                </Scroll>
              </Listing>
            </If>
            <Text class="select-text text-[13px] leading-5 text-muted-foreground">{t("apps.channels_private")}</Text>
          </If>
        </If>
      </View>
    </Modal>
  );
  return (
    <If when={!wide()} else={beside()}>
      <Panel open={props.open} title={t("where.title")} note={props.note} onClose={props.onClose}>
        <If when={(channels()?.length ?? 0) > FEW}><View class="px-4 pt-4"><SearchField label={t("where.search")} value={query()} onChange={query.set} class="h-12 rounded-[14px]" /></View></If>
        <Scroll style={{ maxHeight: panelHeight() }} contentClass="gap-2.5 px-4 pt-4" keyboardShouldPersistTaps="handled">
          <If when={props.mine && !query().trim()}><Option title={t("where.me")} detail={t("where.me_about")} disabled={props.busy} onPress={() => props.onPick(null)} /></If>
          <If when={props.rooms}>
            <If when={channels()} else={<If when={failed()} else={<Waiting class="px-2 py-4" />}><Blank text={t("where.failed")} onRetry={() => void load()} /></If>}>
              <Each of={found()} key={(channel) => channel.id}>
                {(channel) => <Option title={`#${channel().name}`} detail={size(channel())} disabled={props.busy} onPress={() => props.onPick(channel())} />}
              </Each>
              <Text class="select-text px-2 pt-1 text-sm leading-5 text-muted-foreground">{t("apps.channels_private")}</Text>
            </If>
          </If>
        </Scroll>
      </Panel>
    </If>
  );
}
