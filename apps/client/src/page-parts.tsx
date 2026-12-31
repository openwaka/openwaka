import { batch, computed, Image, inputModality, keyboardFrame, signal, Text, View, windowSize, type JSX } from "nsh";
import { Button as Press } from "nsh/base";
import { t } from "nsh/i18n";
import {
  Badge, Button, ContextMenu, DropdownMenu, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, Select, Tabs, TabsList, TabsTrigger, Tooltip,
} from "nsh-ui";

import arrowUpRight from "../assets/arrow-up-right.svg";
import calendarDays from "../assets/calendar-days.svg";
import download from "../assets/download.svg";
import ellipsis from "../assets/ellipsis.svg";
import play from "../assets/play.svg";
import target from "../assets/target.svg";
import zap from "../assets/zap.svg";
import { android, Cta, dense, DialogScroll, Icon, Option, OptionGroup, Options, optionsHeight, Panel, wide, WITHIN, type IconName } from "./ui";

/** What the pages with scheduled tasks, activity and goals put together from the component library. */

const ICONS = { arrowUpRight, calendarDays, download, ellipsis, play, target, zap };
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

/** The look of a button with only an icon at the end of a row. */
const iconBox = () => dense() ? `h-8 w-8 ${WITHIN}` : `rounded-full ${android() ? "h-12 w-12" : "h-11 w-11"}`;

/** An action of a row that is only an icon. A pointer that rests on it reads its name, and `about` names the row to a screen reader. */
export function IconAct(props: { icon: PartIconName; label: string; about: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Button
      variant="ghost" iconOnly size="sm" accessibilityLabel={`${props.label} ${props.about}`} disabled={props.disabled} onPress={() => props.onPress()}
      tooltip={<Tooltip>{props.label}</Tooltip>} class={iconBox()}
    >
      <PartIcon name={props.icon} size={16} class="tint-foreground" />
    </Button>
  );
}

/** What else a row offers. A line stands over one that is `apart` from those before it. */
export type Choice = { id: string; label: string; icon?: "copy"; danger?: boolean; apart?: boolean; onPress: () => void };

/** The items of a menu, the same behind a row's "More" and under a right click. */
export const Choices = (props: { of: Choice[] }) => (
  <Each of={props.of} key={(choice) => choice.id}>
    {(choice) => (
      <>
        <If when={(choice().danger || choice().apart) && choice().id !== props.of[0]?.id}><DropdownMenuSeparator /></If>
        <DropdownMenuItem icon={choice().icon} variant={choice().danger ? "destructive" : "default"} onSelect={() => choice().onPress()}>{choice().label}</DropdownMenuItem>
      </>
    )}
  </Each>
);

/** What a phone offers to do with one thing, whose name is the title. */
type Offer = { title: string; note?: string; choices: Choice[] };
const offering = signal(false);
/** Stays while the sheet goes away, so its words do too. */
const offered = signal<Offer | null>(null);
/** A phone has these choices in a sheet, like those of an open conversation, and not in a menu. */
const inSheet = () => !dense() && !wide();
const offer = (next: Offer) => batch(() => { offered.set(next); offering.set(true); });

/** Choices in a sheet, which goes away before it does one: those that take something away apart from the others. */
export const OfferedChoices = (props: { of: Choice[]; onClose: () => void }) => (
  <Each of={[false, true]}>
    {(danger) => {
      const own = () => props.of.filter((choice) => Boolean(choice.danger) === danger());
      return (
        <If when={own().length}>
          <OptionGroup>
            <Each of={own()} key={(choice) => choice.id}>
              {(choice, index) => <Option at={index()} look={danger() ? "danger" : undefined} title={choice().label} onPress={() => { props.onClose(); choice().onPress(); }} />}
            </Each>
          </OptionGroup>
        </If>
      );
    }}
  </Each>
);

/** Holds what `HoldMenu` and `MoreMenu` offer on a phone. The app has one, over every page. */
export const OfferSheet = () => (
  <Panel open={offering()} title={offered()?.title ?? ""} note={offered()?.note} onClose={() => offering.set(false)}>
    <DialogScroll tall={optionsHeight()}><Options><OfferedChoices of={offered()?.choices ?? []} onClose={() => offering.set(false)} /></Options></DialogScroll>
  </Panel>
);

/** Has the choices under a right click on a computer, and on a phone for a held finger, in its sheet. `label` heads the menu. */
export const HoldMenu = (props: Offer & { label?: string; small?: boolean; children: JSX.Element }) => (
  <ContextMenu
    disabled={!props.choices.length} contentClass="min-w-44" size={props.small ? "sm" : "md"} trigger={props.children}
    // The library still says when a finger was held. Its own sheet stays away.
    open={inSheet() ? false : undefined}
    onOpenChange={({ open }) => { if (open && inSheet()) offer({ title: props.title, note: props.note, choices: props.choices }); }}
  >
    <If when={props.label}><DropdownMenuLabel>{props.label}</DropdownMenuLabel></If>
    <Choices of={props.choices} />
  </ContextMenu>
);

/** A menu under a `button`. The library's menu is a stop of the Tab key itself, so the button takes `focusable={false}` and the ring goes around the menu. */
export const ButtonMenu = (props: { button: JSX.Element; children: JSX.Element }) => (
  <DropdownMenu align="end" contentClass="min-w-52" class={`rounded-md ${inputModality() === "keyboard" ? "focus-within:ring-2 focus-within:ring-link" : ""}`} trigger={props.button}>{props.children}</DropdownMenu>
);

/** "More" at the end of a row. */
export function MoreMenu(props: { about: string; choices: Choice[]; disabled?: boolean }) {
  const more = (onPress?: () => void) => (
    <Button variant="ghost" iconOnly size="sm" focusable={onPress ? undefined : false} accessibilityLabel={`${t("tasks.more")} ${props.about}`} tooltip={<Tooltip>{t("tasks.more")}</Tooltip>} class={iconBox()} disabled={props.disabled} onPress={onPress}>
      <PartIcon name="ellipsis" size={16} class="tint-foreground" />
    </Button>
  );
  return (
    <If when={inSheet()} else={<ButtonMenu button={more()}><Choices of={props.choices} /></ButtonMenu>}>
      {more(() => offer({ title: props.about, choices: props.choices }))}
    </If>
  );
}

/** The size of a field on a phone, which has them all as tall. */
export const box = () => dense() ? "" : "h-[50px] rounded-[14px] px-4";

/** What a phone shows in place of a field that opens something: its value, and the sign of what a press brings. */
export const FieldButton = (props: { testID: string; label: string; text: string; icon: IconName; onPress: () => void }) => (
  <Press
    testID={props.testID} accessibilityLabel={props.label} accessibilityValue={{ text: props.text }} onPress={props.onPress}
    class={`flex-row items-center justify-between gap-3 border border-input bg-card active:bg-muted ${box()}`}
  >
    <Text class="shrink truncate text-base text-foreground">{props.text}</Text>
    <Icon name={props.icon} size={18} class="tint-muted-foreground" />
  </Press>
);

/** One of a few values: in the library's list on a computer, and on a phone in a sheet like all others, which marks the one it has. */
export function Pick(props: { testID: string; label: string; items: { value: string; title: string }[]; value: string; onChange: (value: string) => void }) {
  const open = signal(false);
  return (
    <If
      when={dense()}
      else={
        <>
          <FieldButton testID={props.testID} label={props.label} text={props.items.find(({ value }) => value === props.value)?.title ?? ""} icon="chevronDown" onPress={() => open.set(true)} />
          <Panel open={open()} title={props.label} onClose={() => open.set(false)}>
            <DialogScroll tall={optionsHeight()}>
              <Options>
                <OptionGroup>
                  <Each of={props.items} key={(item) => item.value}>
                    {(item, index) => {
                      const chosen = () => item().value === props.value;
                      return <Option at={index()} title={item().title} selected={chosen()} end={<If when={chosen()}><Icon name="check" size={20} class="tint-link" /></If>} onPress={() => { open.set(false); props.onChange(item().value); }} />;
                    }}
                  </Each>
                </OptionGroup>
              </Options>
            </DialogScroll>
          </Panel>
        </>
      }
    >
      <Select triggerTestID={props.testID} class="w-full" accessibilityLabel={props.label} cover={false} items={props.items} value={props.value} onChange={({ value }) => { if (value) props.onChange(value); }} />
    </If>
  );
}

/** One of a few views or filters. `count` says how much each holds. */
export function Segments<Value extends string>(props: { label: string; items: { value: Value; text: string; count?: number }[]; value: Value; onChange: (value: Value) => void }) {
  return (
    <Tabs value={props.value} onChange={({ value }) => props.onChange(value as Value)} class={dense() ? "" : "max-w-full"}>
      <TabsList role="radiogroup" accessibilityLabel={props.label} overflow={dense() ? null : "scroll"} class={dense() ? "" : `max-w-full ${android() ? "h-12" : "h-11"}`}>
        <Each of={props.items} key={(item) => item.value}>
          {(item) => (
            <TabsTrigger value={item().value} count={item().count === undefined ? null : String(item().count)} countClass="text-xs" class={dense() ? "" : "h-full"} labelClass={dense() ? "" : "text-[15px]"}>
              {item().text}
            </TabsTrigger>
          )}
        </Each>
      </TabsList>
    </Tabs>
  );
}

const TONES = { good: "success", bad: "destructive", calls: "info", quiet: "secondary" } as const;
export type Tone = keyof typeof TONES;
/** A state in one word. */
export const State = (props: { text: string; tone: Tone }) => <Badge variant={TONES[props.tone]}>{props.text}</Badge>;

/** What was last there, so that a dialog keeps its words while it goes away. */
export function lasting<Value>(read: () => Value | null) {
  let last: Value | null = null;
  return computed(() => (last = read() ?? last));
}

/** What a dialog asks, which scrolls in a low window, over its buttons: on a computer at the right with the main one last, and on a phone as wide as the sheet. `aside` is one more way on. */
export function Form(props: {
  action: string; ready: boolean; busy?: boolean; aside?: { label: string; onPress: () => void } | null; onAction: () => void; onClose: () => void; children: JSX.Element;
}) {
  const main = () => <Cta label={props.action} disabled={!props.ready} busy={props.busy} onPress={props.onAction} />;
  const aside = () => <If when={props.aside}>{(other) => <Cta look="plain" label={other().label} class={dense() ? "-ml-4" : ""} disabled={props.busy} onPress={() => other().onPress()} />}</If>;
  return (
    <>
      <DialogScroll tall={dense() ? windowSize().height - 150 : (windowSize().height - keyboardFrame().height) * (wide() ? 1 : 0.62) - (wide() ? 200 : 0)} class={`gap-4 pb-0.5 pt-4 ${dense() ? "px-5" : "px-6"}`}>{props.children}</DialogScroll>
      <If when={dense()} else={<View class="gap-1 px-4 pt-4">{main()}{aside()}</View>}>
        <View class="flex-row items-center gap-2 px-5 pb-1 pt-4">
          {aside()}
          <View class="flex-1" />
          <Cta look="quiet" label={t("common.cancel")} onPress={props.onClose} />
          {main()}
        </View>
      </If>
    </>
  );
}
