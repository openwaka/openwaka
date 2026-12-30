import { Image, keyboardFrame, localeSettings, safeArea, Scroll, Text, View, windowSize, type JSX } from "nsh";
import { Button, Dialog, Input, Menu, MenuItem, Select, TimeField, Toggle, ToggleGroup, Tooltip } from "nsh/base";
import { t } from "nsh/i18n";

import calendarDays from "../assets/calendar-days.svg";
import ellipsis from "../assets/ellipsis.svg";
import pause from "../assets/pause.svg";
import play from "../assets/play.svg";
import target from "../assets/target.svg";
import { BackLink, Icon, IconButton, Panel, RIPPLE, topSpace, wide, type Back, type IconName } from "./ui";

/** The parts of the pages with scheduled tasks, activity and goals, as the owner's design draws them. */

const ICONS = { calendarDays, ellipsis, pause, play, target };
export type PartIconName = IconName | keyof typeof ICONS;

/** An icon of the app's set, or one that only these pages use. */
export function PartIcon(props: { name: PartIconName; size?: number; class: string }) {
  const own = () => ICONS[props.name as keyof typeof ICONS];
  return (
    <If when={own()} else={<Icon name={props.name as IconName} size={props.size} class={props.class} />}>
      {(src) => <Image src={src()} class={props.class} style={{ width: props.size ?? 20, height: props.size ?? 20 }} />}
    </If>
  );
}

const FOCUS = "focus-visible:ring-2 focus-visible:ring-link";
/** What a person writes in or chooses from has a stronger outline than a panel. */
const OUTLINE = "border border-[#d6d6d6] dark:border-border";
/** How tall a control is: for a pointer, or for a finger. */
const control = () => wide() ? "h-9 rounded-[8px]" : "h-11 rounded-[12px]";
const words = () => wide() ? "text-sm" : "text-base";

const LOOKS = {
  solid: { box: "bg-primary hover:bg-primary-deep active:bg-primary-deep", text: "text-primary-foreground", icon: "tint-primary-foreground" },
  outline: { box: `${OUTLINE} bg-card hover:bg-muted active:bg-accent`, text: "text-foreground", icon: "tint-foreground" },
  plain: { box: "hover:bg-accent/70 active:bg-accent", text: "text-foreground", icon: "tint-foreground" },
  danger: { box: "hover:bg-destructive/10 active:bg-destructive/15", text: "text-destructive", icon: "tint-destructive" },
};

/** A button of a page, a row or a dialog. `about` names its row to a screen reader. */
export function Act(props: { label: string; about?: string; look?: keyof typeof LOOKS; icon?: PartIconName; disabled?: boolean; class?: string; testID?: string; onPress: () => void }) {
  const look = () => LOOKS[props.look ?? "outline"];
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.about ? `${props.label} ${props.about}` : undefined}
      onPress={props.onPress}
      disabled={props.disabled}
      android={RIPPLE}
      class={`flex-row items-center justify-center gap-2 px-[14px] disabled:opacity-50 ${FOCUS} ${control()} ${look().box} ${props.class ?? ""}`}
    >
      <If when={props.icon}>{(name) => <PartIcon name={name()} size={16} class={look().icon} />}</If>
      <Text class={`font-medium ${words()} ${look().text}`}>{props.label}</Text>
    </Button>
  );
}

/** An action that is only an icon. A pointer that rests on it reads its name. */
export function IconAct(props: { icon: PartIconName; label: string; about?: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Button
      accessibilityLabel={props.about ? `${props.label} ${props.about}` : props.label}
      onPress={props.onPress}
      disabled={props.disabled}
      android={RIPPLE}
      tooltip={<Hint text={props.label} />}
      class={`items-center justify-center hover:bg-accent/70 active:bg-accent disabled:opacity-40 ${FOCUS} ${iconBox()}`}
    >
      <PartIcon name={props.icon} size={16} class="tint-foreground" />
    </Button>
  );
}
const iconBox = () => wide() ? "h-9 w-9 rounded-[8px]" : "h-11 w-11 rounded-full";

const Hint = (props: { text: string }) => (
  <Tooltip placement="top" offset={6} class="rounded-[6px] bg-foreground px-2 py-1"><Text class="text-xs font-medium text-background">{props.text}</Text></Tooltip>
);

const popup = () => wide() ? "min-w-52 rounded-[12px] border border-border bg-card p-1 shadow-lg shadow-black/10" : "min-w-60 rounded-[20px] border border-border bg-card p-2 shadow-xl shadow-black/15";
const popupRow = () => `flex-row items-center gap-2.5 focus:bg-muted hover:bg-muted active:bg-accent disabled:opacity-50 ${wide() ? "min-h-9 rounded-[8px] px-2.5" : "min-h-12 rounded-[14px] px-3"}`;

/** What else a row offers. */
export type Choice = { id: string; label: string; danger?: boolean; onPress: () => void };

const Choices = (props: { of: Choice[] }) => (
  <Each of={props.of} key={(choice) => choice.id}>
    {(choice) => <MenuItem onSelect={() => choice().onPress()} class={popupRow()}><Text class={`${words()} ${choice().danger ? "text-destructive" : "text-foreground"}`}>{choice().label}</Text></MenuItem>}
  </Each>
);

/** "More" at the end of a row. */
export function MoreMenu(props: { about: string; choices: Choice[] }) {
  return (
    <Menu
      presentation="popover"
      align="end"
      offset={4}
      popupClass={popup()}
      trigger={
        <View role="button" accessibilityLabel={`${t("tasks.more")} ${props.about}`} tooltip={<Hint text={t("tasks.more")} />} class={`items-center justify-center hover:bg-accent/70 active:bg-accent ${FOCUS} ${iconBox()}`}>
          <PartIcon name="ellipsis" size={18} class="tint-foreground" />
        </View>
      }
    >
      <Choices of={props.choices} />
    </Menu>
  );
}

/** What a right click on a row, or a finger held on it, offers: the same as its "More". */
export const contextLook = () => ({ presentation: "popover" as const, popupClass: popup() });
export const ContextChoices = Choices;

/** One of a few views or filters. `count` says how much each holds. */
export function Segments<Value extends string>(props: { label: string; items: { value: Value; text: string; count?: number }[]; value: Value; onChange: (value: Value) => void }) {
  return (
    <ToggleGroup axis="horizontal" accessibilityLabel={props.label} class={`flex-row bg-accent/75 p-0.5 ${control()}`}>
      <Each of={props.items} key={(item) => item.value}>
        {(item) => {
          const on = () => item().value === props.value;
          return (
            <Toggle
              pressed={on()}
              accessibilityLabel={item().count === undefined ? item().text : `${item().text} ${item().count}`}
              onChange={() => props.onChange(item().value)}
              class={`h-full flex-row items-center gap-1.5 px-3 ${wide() ? "rounded-[6px]" : "rounded-[10px]"} ${FOCUS} ${on() ? "bg-card shadow-sm shadow-black/10" : "active:opacity-60"}`}
            >
              <Text class={`font-medium ${words()} ${on() ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}>{item().text}</Text>
              <If when={item().count !== undefined}><Text class={`text-xs font-medium ${on() ? "text-foreground/70" : "text-muted-foreground"}`}>{item().count}</Text></If>
            </Toggle>
          );
        }}
      </Each>
    </ToggleGroup>
  );
}

/** One of several, in a list that opens at the field. */
export function Pick<Value extends string>(props: { label: string; items: { value: Value; title: string }[]; value: Value; class?: string; testID?: string; onChange: (value: Value) => void }) {
  const title = () => props.items.find(({ value }) => value === props.value)?.title ?? "";
  return (
    <Select
      testID={props.testID}
      accessibilityLabel={props.label}
      presentation="popover"
      cover={false}
      offset={4}
      items={props.items}
      value={props.value}
      onChange={({ value }) => { if (value !== null) props.onChange(value as Value); }}
      popupClass={popup()}
      renderItem={(item) => (
        <View class={popupRow()}>
          <Text class={`shrink flex-1 text-foreground ${words()}`}>{item.title}</Text>
          <If when={item.value === props.value}><Icon name="check" size={16} class="tint-foreground" /></If>
        </View>
      )}
      itemClass={`${wide() ? "rounded-[8px]" : "rounded-[14px]"} focus:bg-muted`}
      class={props.class}
      trigger={
        <View class={`w-full flex-row items-center gap-2 bg-card pl-[14px] pr-2.5 hover:bg-muted ${FOCUS} ${OUTLINE} ${control()}`}>
          <Text class={`shrink flex-1 truncate text-foreground ${words()}`}>{title()}</Text>
          <Icon name="chevronDown" size={16} class="tint-muted-foreground" />
        </View>
      }
    />
  );
}

/** The search over a list. */
export function Find(props: { label: string; value: string; onChange: (value: string) => void; class?: string }) {
  return (
    <View class={`flex-row items-center gap-2.5 bg-card px-3 ${OUTLINE} ${control()} ${props.class ?? ""}`}>
      <Icon name="search" size={16} class="tint-muted-foreground" />
      <Input
        testID="find"
        accessibilityLabel={props.label}
        placeholder={props.label}
        autoCapitalize="none"
        autoCorrect={false}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        class={`h-full flex-1 text-foreground caret-link placeholder:text-muted-foreground ${words()}`}
      />
    </View>
  );
}

/** A name over what it names. */
export function Labeled(props: { label: string; class?: string; children: JSX.Element }) {
  return <View class={`gap-2 ${props.class ?? ""}`}><Text class="text-sm font-medium text-foreground">{props.label}</Text>{props.children}</View>;
}

/** A line, or with `tall` a few of them, that the person writes. */
export function Write(props: { label: string; hint: string; value: string; tall?: boolean; max: number; testID?: string; onChange: (value: string) => void; onSubmit?: () => void }) {
  return (
    <Labeled label={props.label}>
      <Input
        testID={props.testID}
        accessibilityLabel={props.label}
        placeholder={props.hint}
        maxLength={props.max}
        multiline={props.tall}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={props.onSubmit}
        class={`bg-card px-3 text-foreground caret-link placeholder:text-muted-foreground focus:border-link ${OUTLINE} ${words()} ${props.tall ? `max-h-40 min-h-20 py-2 ${wide() ? "rounded-[8px]" : "rounded-[12px]"}` : control()}`}
      />
    </Labeled>
  );
}

/** A time of the day for a keyboard and a pointer. A phone has wheels or a clock instead (`schedule.tsx`). */
export function TimeInput(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <View class={`flex-row items-center bg-card px-3 ${OUTLINE} ${control()}`}>
      <TimeField
        testID="time"
        accessibilityLabel={props.label}
        value={props.value}
        hourCycle={["h11", "h12"].includes(localeSettings().hourCycle) ? "h12" : "h23"}
        onChange={({ value }) => props.onChange(value.slice(0, 5))}
        class="flex-1 flex-row items-center"
        segmentClass="rounded-[4px] px-0.5 text-sm text-foreground focus:bg-primary focus:text-primary-foreground"
        separatorClass="text-sm text-foreground"
      />
      <Icon name="clock" size={16} class="tint-foreground" />
    </View>
  );
}

/** A white box of rows, which `Line` divides. */
export const Listing = (props: { testID?: string; class?: string; children: JSX.Element }) => (
  <View testID={props.testID} class={`overflow-hidden rounded-[12px] border border-border bg-card ${props.class ?? ""}`}>{props.children}</View>
);
/** The line over every row but the first. */
export const lined = (index: number) => index ? "border-t border-border/80" : "";

/** A row of a dialog that a press chooses. `chosen` marks the one that counts now. */
export function Entry(props: { title: string; detail?: string; lead?: JSX.Element; chosen?: boolean; disabled?: boolean; class?: string; onPress: () => void }) {
  return (
    <Button onPress={props.onPress} disabled={props.disabled} selected={props.chosen} android={RIPPLE} class={`min-h-[52px] flex-row items-center gap-3 px-4 py-2 hover:bg-muted active:bg-accent disabled:opacity-50 ${FOCUS} ${props.class ?? ""}`}>
      {props.lead}
      <View class="shrink flex-1">
        <Text class={`font-medium leading-[21px] text-foreground ${words()}`}>{props.title}</Text>
        <If when={props.detail}><Text class="text-[13px] leading-5 text-muted-foreground">{props.detail}</Text></If>
      </View>
      <If when={props.chosen}><Icon name="check" size={18} class="tint-link" /></If>
    </Button>
  );
}

const TONES = { good: ["bg-success/10", "text-success"], bad: ["bg-destructive/10", "text-destructive"], calls: ["bg-pale", "text-link"], quiet: ["bg-accent", "text-muted-foreground"] } as const;
export type Tone = keyof typeof TONES;
/** A state in one word. */
export const Badge = (props: { text: string; tone: Tone }) => (
  <View class={`h-5 justify-center rounded-full px-2 ${TONES[props.tone][0]}`}><Text maxFontSizeMultiplier={1.2} class={`text-xs font-medium ${TONES[props.tone][1]}`}>{props.text}</Text></View>
);

export const Section = (props: { title: string; children: JSX.Element }) => (
  <View class="gap-3 pt-8"><Text role="header" class="text-lg font-semibold leading-6 text-foreground">{props.title}</Text>{props.children}</View>
);

/** A page beside the sidebar, or a phone's page: the way back, its name with what it offers, and what it holds. `under` goes below the name on a phone, where nothing fits beside it. */
export function Screen(props: { testID: string; title: string; note?: string; back: Back | null; actions?: JSX.Element; children: JSX.Element }) {
  return (
    <View testID={props.testID} class="flex-1 bg-background pb-[env(keyboard-inset-height)]" style={{ paddingTop: wide() ? 0 : topSpace() }}>
      <If when={wide() ? null : props.back}>{(back) => <View class="px-4"><BackLink back={back()} /></View>}</If>
      <Scroll class="flex-1" contentStyle={{ paddingTop: wide() ? Math.max(47, topSpace()) : 8, paddingBottom: Math.max(safeArea().bottom, 16) + 24 }} keyboardShouldPersistTaps="handled">
        <View class={`w-full self-center ${wide() ? "max-w-[1040px] px-8" : "px-4"}`}>
          <If when={wide() ? props.back : null}>{(back) => <View class="-mt-3 pb-1"><BackLink back={back()} /></View>}</If>
          <View class={wide() ? "min-h-9 flex-row items-start gap-6" : "gap-3"}>
            <Text role="header" class={`shrink text-pretty font-semibold text-foreground ${wide() ? "flex-1 text-[26px] leading-[34px] tracking-[-0.3px]" : "px-1 text-[30px] font-bold leading-9"}`}>{props.title}</Text>
            <If when={props.actions}><View class="flex-row flex-wrap items-center gap-1">{props.actions}</View></If>
          </View>
          <If when={props.note}><Text class={`text-pretty text-muted-foreground ${wide() ? "pt-1.5 text-sm leading-5" : "px-1 pt-1.5 text-base leading-6"}`}>{props.note}</Text></If>
          {props.children}
        </View>
      </Scroll>
    </View>
  );
}

/** What a page says when it has nothing to show, and the way on. */
export function Nothing(props: { title: string; about?: string; children?: JSX.Element }) {
  return (
    <View class="items-center gap-1.5 px-6 py-16">
      <Text class="text-pretty text-center text-base font-medium text-foreground">{props.title}</Text>
      <If when={props.about}><Text class="max-w-[440px] text-pretty text-center text-sm leading-5 text-muted-foreground">{props.about}</Text></If>
      <If when={props.children}><View class="flex-row flex-wrap justify-center gap-2 pt-3">{props.children}</View></If>
    </View>
  );
}

/** The list did not load. */
export const Failed = (props: { onRetry: () => void }) => <Nothing title={t("common.load_failed")}><Act label={t("common.retry")} onPress={props.onRetry} /></Nothing>;

/** Where rows will be, while the server answers. */
export const Skeleton = () => (
  <Listing testID="skeleton">
    <Each of={[176, 232, 144]}>
      {(width, index) => (
        <View accessibilityElementsHidden class={`h-[74px] flex-row items-center gap-3.5 px-5 ${lined(index())}`}>
          <View class="h-8 w-8 rounded-full bg-muted" />
          <View class="gap-2.5"><View class="h-3.5 rounded-full bg-muted" style={{ width: width() }} /><View class="h-3 rounded-full bg-muted" style={{ width: width() * 1.4 }} /></View>
        </View>
      )}
    </Each>
  </Listing>
);

/** A dialog in the middle of a wide window with its buttons at the foot, and a sheet on a phone. */
export function Modal(props: { open: boolean; title: string; note?: string; width?: number; foot?: JSX.Element; onClose: () => void; children: JSX.Element }) {
  const tallest = () => windowSize().height - keyboardFrame().height;
  return (
    <If
      when={wide()}
      else={
        <Panel open={props.open} title={props.title} note={props.note} onClose={props.onClose}>
          <Scroll style={{ maxHeight: tallest() * 0.62 }} contentClass="px-5 pt-4" keyboardShouldPersistTaps="handled">{props.children}</Scroll>
          <If when={props.foot}><View class="flex-row flex-wrap justify-end gap-2 px-5 pt-4">{props.foot}</View></If>
        </Panel>
      }
    >
      <Dialog
        open={props.open}
        onOpenChange={({ open }) => { if (!open) props.onClose(); }}
        animation="fade"
        accessibilityLabel={props.title}
        class="m-auto overflow-hidden rounded-[16px] bg-card shadow-2xl shadow-black/30"
        style={{ width: props.width ?? 512 }}
        backdropClass="bg-black/35"
      >
        <View class="flex-row items-start pl-5 pr-[18px] pt-[18px]">
          <View class="shrink flex-1 pt-px">
            <Text role="header" class="text-pretty text-lg font-semibold leading-[26px] text-foreground">{props.title}</Text>
            <If when={props.note}><Text class="pt-1 text-pretty text-[13px] leading-5 text-muted-foreground">{props.note}</Text></If>
          </View>
          <IconButton icon="x" label={t("common.close")} size={18} onPress={props.onClose} class="h-9 w-9 rounded-[8px] hover:bg-accent/70" />
        </View>
        <Scroll style={{ maxHeight: tallest() - 180 }} contentClass="px-5 pb-0.5 pt-4" keyboardShouldPersistTaps="handled">{props.children}</Scroll>
        <View class={`flex-row items-center justify-end gap-2 px-5 pb-5 ${props.foot ? "pt-4" : ""}`}>{props.foot}</View>
      </Dialog>
    </If>
  );
}
