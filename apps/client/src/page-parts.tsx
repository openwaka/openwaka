import { computed, Image, keyboardFrame, Scroll, View, windowSize, type JSX } from "nsh";
import { t } from "nsh/i18n";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Badge, Button, DropdownMenu, DropdownMenuItem,
  DropdownMenuSeparator, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle, Tabs, TabsList, TabsTrigger, Tooltip,
} from "nsh-ui";

import calendarDays from "../assets/calendar-days.svg";
import ellipsis from "../assets/ellipsis.svg";
import play from "../assets/play.svg";
import target from "../assets/target.svg";
import { Card, Cta, dense, Icon, Waiting, wide, type IconName } from "./ui";

/** What the pages with scheduled tasks, activity and goals put together from the component library. */

const ICONS = { calendarDays, ellipsis, play, target };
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
const iconBox = () => dense() ? "h-8 w-8" : "h-11 w-11 rounded-full";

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

/** What else a row offers. */
export type Choice = { id: string; label: string; danger?: boolean; onPress: () => void };

/** The items of a row's menu, the same behind its "More" and under a right click or a held finger. */
export const Choices = (props: { of: Choice[] }) => (
  <Each of={props.of} key={(choice) => choice.id}>
    {(choice) => (
      <>
        <If when={choice().danger}><DropdownMenuSeparator /></If>
        <DropdownMenuItem variant={choice().danger ? "destructive" : "default"} onSelect={() => choice().onPress()}>{choice().label}</DropdownMenuItem>
      </>
    )}
  </Each>
);

/** "More" at the end of a row. */
export function MoreMenu(props: { about: string; choices: Choice[] }) {
  return (
    <DropdownMenu
      align="end"
      contentClass="min-w-52"
      trigger={
        <Button variant="ghost" iconOnly size="sm" accessibilityLabel={`${t("tasks.more")} ${props.about}`} tooltip={<Tooltip>{t("tasks.more")}</Tooltip>} class={iconBox()}>
          <PartIcon name="ellipsis" size={16} class="tint-foreground" />
        </Button>
      }
    >
      <Choices of={props.choices} />
    </DropdownMenu>
  );
}

/** One of a few views or filters. `count` says how much each holds. */
export function Segments<Value extends string>(props: { label: string; items: { value: Value; text: string; count?: number }[]; value: Value; onChange: (value: Value) => void }) {
  return (
    <Tabs value={props.value} onChange={({ value }) => props.onChange(value as Value)}>
      <TabsList role="radiogroup" accessibilityLabel={props.label}>
        <Each of={props.items} key={(item) => item.value}>
          {(item) => (
            <TabsTrigger value={item().value} count={item().count === undefined ? null : String(item().count)} countClass="text-xs">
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

/** What a page says when it has nothing to show, and the way on. */
export function Nothing(props: { title: string; about?: string; children?: JSX.Element }) {
  return (
    <Empty class="flex-none py-16">
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <If when={props.about}><EmptyDescription>{props.about}</EmptyDescription></If>
      </EmptyHeader>
      <If when={props.children}><EmptyContent class="flex-row flex-wrap justify-center gap-2">{props.children}</EmptyContent></If>
    </Empty>
  );
}

/** The panel of rows, while the server answers. */
export const WaitingRows = () => <Card testID="skeleton"><Waiting class="px-5 py-[18px]" /></Card>;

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
      <Scroll style={{ maxHeight: (windowSize().height - keyboardFrame().height) * (wide() ? 1 : 0.62) - (wide() ? 200 : 0) }} contentClass={`gap-4 pb-0.5 pt-4 ${dense() ? "px-5" : "px-6"}`} keyboardShouldPersistTaps="handled">{props.children}</Scroll>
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

/** Asks before something that the member cannot simply take back. */
export function Confirm(props: { open: boolean; title: string; text: string; action: string; danger?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <AlertDialog open={props.open} onOpenChange={({ open }) => { if (!open) props.onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant={props.danger ? "destructive" : "default"} onPress={props.onConfirm}>{props.action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
