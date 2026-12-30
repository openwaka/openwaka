import { safeArea, Scroll, Text, View, windowSize, type JSX } from "nsh";
import { Button, Dialog, Input, Menu, MenuItem, Radio, RadioGroup } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { language } from "./session";
import { BackLink, Icon, IconButton, menuBox, menuRow, Panel, topSpace, wide, type Back, type IconName } from "./ui";

/*
 * The parts that the pages of the sidebar share: a page with its actions, a section, a white box of rows, and a dialog. They follow
 * the measures of the design, and give way to the parts of the component library.
 */

const FOCUS = "focus-visible:ring-2 focus-visible:ring-link";

const ACTS = {
  solid: { box: "bg-primary active:bg-primary-deep hover:bg-primary/90", text: "text-primary-foreground", icon: "tint-primary-foreground" },
  outline: { box: "border border-border bg-card active:bg-muted hover:bg-muted/60", text: "text-foreground", icon: "tint-foreground" },
  plain: { box: "active:bg-muted hover:bg-muted/60", text: "text-foreground", icon: "tint-foreground" },
  link: { box: "active:opacity-60", text: "text-link", icon: "tint-link" },
};

/** A button beside a title, in a row or at the foot of a dialog. `about` names the row to a screen reader. */
export function Act(props: { label: string; about?: string; look?: keyof typeof ACTS; icon?: IconName; disabled?: boolean; class?: string; testID?: string; onPress: () => void }) {
  const look = () => ACTS[props.look ?? "outline"];
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.about ? `${props.label} ${props.about}` : undefined}
      onPress={props.onPress}
      disabled={props.disabled}
      class={`flex-row items-center justify-center gap-2 rounded-lg disabled:opacity-40 ${wide() ? "min-h-9" : "min-h-11"} ${props.look === "link" ? "px-1" : "px-3.5"} ${FOCUS} ${look().box} ${props.class ?? ""}`}
    >
      <If when={props.icon}>{(icon) => <Icon name={icon()} size={16} class={look().icon} />}</If>
      <Text class={`text-center text-sm font-medium ${look().text}`}>{props.label}</Text>
    </Button>
  );
}

/** How near the end of a page has to be before a long list shows more. */
const NEAR = 800;

/** A page of the sidebar. `lead` stands before the title, `actions` at its right, and `width` is that of the column. `onEnd` runs near the end of a long list. */
export function PlacePage(props: { back?: Back | null; title: string; note?: string | null; lead?: JSX.Element; actions?: JSX.Element; width?: 896 | 976; testID?: string; onEnd?: () => void; children: JSX.Element }) {
  const column = () => ({ maxWidth: (props.width ?? 896) + (wide() ? 64 : 40) });
  return (
    <View testID={props.testID} class="flex-1 bg-background pb-[env(keyboard-inset-height)]" style={{ paddingTop: topSpace() }}>
      <Scroll
        class="flex-1"
        keyboardShouldPersistTaps="handled"
        onScroll={({ offset, contentSize, size }) => { if (offset.y + size.height > contentSize.height - NEAR) props.onEnd?.(); }}
      >
        <View class={`w-full self-center ${wide() ? "px-8 pt-6" : "px-5"}`} style={{ ...column(), paddingBottom: Math.max(safeArea().bottom, 16) + 32 }}>
          <If when={props.back}>
            {(back) => (
              <If when={wide()} else={<View class="-ml-1"><BackLink back={back()} /></View>}>
                <Button onPress={() => back().onPress()} class={`mb-4 min-h-8 flex-row items-center gap-2 self-start rounded-lg pr-2 active:opacity-60 ${FOCUS}`}>
                  <Icon name="arrowLeft" size={16} class="tint-muted-foreground" />
                  <Text class="text-sm font-medium text-muted-foreground">{back().label}</Text>
                </Button>
              </If>
            )}
          </If>
          <View class="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <View class="min-w-0 shrink flex-row items-center gap-4">
              {props.lead}
              <View class="min-w-0 shrink">
                <Text role="header" class="text-[26px] font-semibold leading-8 text-foreground">{props.title}</Text>
                <If when={props.note}><Text class="text-sm leading-5 text-muted-foreground">{props.note}</Text></If>
              </View>
            </View>
            <View class="flex-row items-center gap-2">{props.actions}</View>
          </View>
          {props.children}
        </View>
      </Scroll>
    </View>
  );
}

/** A part of a page under a title of its own. */
export const Section = (props: { title: string; note?: string; testID?: string; children: JSX.Element }) => (
  <View testID={props.testID} class="pt-8">
    <Text role="header" class="text-lg font-semibold leading-6 text-foreground">{props.title}</Text>
    <If when={props.note}><Text class="pt-1 text-[13px] leading-5 text-muted-foreground">{props.note}</Text></If>
    <View class="pt-3">{props.children}</View>
  </View>
);

/** The white box around rows. */
export const Box = (props: { testID?: string; class?: string; children: JSX.Element }) => (
  <View testID={props.testID} class={`overflow-hidden rounded-xl border border-border bg-card ${props.class ?? ""}`}>{props.children}</View>
);

/** What a list says when it is empty, in the place of its rows. */
export const Nothing = (props: { text: string; onRetry?: () => void }) => (
  <View class="min-h-[86px] items-center justify-center gap-3 rounded-xl border border-dashed border-border px-6 py-6">
    <Text class="text-pretty text-center text-sm leading-5 text-muted-foreground">{props.text}</Text>
    <If when={props.onRetry}>{(retry) => <Act label={t("common.retry")} onPress={() => retry()()} />}</If>
  </View>
);

/** Rows that are still on their way. */
export const Skeleton = (props: { rows?: number; class?: string }) => (
  <Box class={props.class}>
    <Each of={Array.from({ length: props.rows ?? 4 }, (_, index) => index)}>
      {(row) => (
        <View accessibilityElementsHidden class={`h-[70px] flex-row items-center gap-3.5 px-5 ${row() ? "border-t border-border" : ""}`}>
          <View class="h-8 w-8 rounded-full bg-muted" />
          <View class="gap-2">
            <View class="h-3 rounded-full bg-muted" style={{ width: 120 + row() % 3 * 32 }} />
            <View class="h-2.5 w-24 rounded-full bg-muted" />
          </View>
        </View>
      )}
    </Each>
  </Box>
);

/** The views of one list, side by side, each with how much it holds. */
export function Segments<T extends string>(props: { label: string; options: { value: T; label: string; count?: number }[]; value: T; onChange: (value: T) => void }) {
  return (
    <RadioGroup axis="horizontal" accessibilityLabel={props.label} class="flex-row self-start rounded-[10px] bg-accent/70 p-0.5">
      <Each of={props.options} key={(option) => option.value}>
        {(option) => (
          <Radio
            checked={props.value === option().value}
            onChange={() => { Haptics.selection(); props.onChange(option().value); }}
            class={`flex-row items-center gap-1.5 rounded-lg px-3 checked:bg-card checked:shadow-sm checked:shadow-black/10 ${wide() ? "h-8" : "h-10"} ${FOCUS}`}
          >
            <Text class={`text-sm font-medium ${props.value === option().value ? "text-foreground" : "text-muted-foreground"}`}>{option().label}</Text>
            <If when={option().count !== undefined}><Text class="text-xs font-medium text-muted-foreground">{String(option().count)}</Text></If>
          </Radio>
        )}
      </Each>
    </RadioGroup>
  );
}

/** A short choice that opens at its button and shows what is chosen. */
export function Picker<T extends string>(props: { label: string; options: { value: T; label: string }[]; value: T; class?: string; onChange: (value: T) => void }) {
  const chosen = () => props.options.find(({ value }) => value === props.value)?.label ?? "";
  return (
    <Menu
      presentation="popover"
      align="end"
      popupClass={wide() ? "min-w-44 rounded-xl border border-border bg-card p-1 shadow-lg shadow-black/15" : menuBox()}
      trigger={
        <View role="button" accessibilityLabel={`${props.label}: ${chosen()}`} class={`flex-row items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 active:bg-muted hover:bg-muted/60 ${wide() ? "h-9" : "h-11"} ${props.class ?? ""}`}>
          <Text class="text-sm font-medium text-foreground">{chosen()}</Text>
          <Icon name="chevronDown" size={14} class="tint-muted-foreground" />
        </View>
      }
    >
      <Each of={props.options} key={(option) => option.value}>
        {(option) => (
          <MenuItem role="menuitemradio" checked={option().value === props.value} onSelect={() => props.onChange(option().value)} class={wide() ? "min-h-8 flex-row items-center gap-2 rounded-lg px-2 focus:bg-muted active:bg-muted" : menuRow()}>
            <View class="w-4"><If when={option().value === props.value}><Icon name="check" size={14} class="tint-foreground" /></If></View>
            <Text class={`text-foreground ${wide() ? "text-sm" : "text-base"}`}>{option().label}</Text>
          </MenuItem>
        )}
      </Each>
    </Menu>
  );
}

const FIELD = "rounded-lg border border-border bg-card";

/** The field that narrows a list. */
export function Search(props: { label: string; value: string; onChange: (value: string) => void; testID?: string; class?: string }) {
  return (
    <View class={`flex-row items-center gap-2.5 px-3 ${FIELD} ${wide() ? "h-9" : "h-11"} ${props.class ?? ""}`}>
      <Icon name="search" size={16} class="tint-muted-foreground" />
      <Input
        testID={props.testID}
        accessibilityLabel={props.label}
        placeholder={props.label}
        autoCapitalize="none"
        autoCorrect={false}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        class={`flex-1 text-foreground caret-link placeholder:text-muted-foreground ${wide() ? "h-8 text-sm" : "h-10 text-base"}`}
      />
    </View>
  );
}

/** A field of a dialog, under its name. */
export function Entry(props: { label: string; value: string; onChange: (value: string) => void; note?: string | null; placeholder?: string; secret?: boolean; multiline?: boolean; disabled?: boolean; onSubmit?: () => void }) {
  return (
    <View class="gap-2">
      <Text class="text-sm font-medium text-foreground">{props.label}</Text>
      <Input
        accessibilityLabel={props.label}
        placeholder={props.placeholder}
        masked={props.secret}
        multiline={props.multiline}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        disabled={props.disabled}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={props.onSubmit}
        class={`px-3 text-foreground caret-link placeholder:text-muted-foreground ${FIELD} ${props.multiline ? "min-h-24 py-2.5" : wide() ? "min-h-9" : "min-h-11"} ${wide() ? "text-sm" : "text-base"}`}
      />
      <If when={props.note}>{(note) => <Text class="text-[13px] leading-5 text-muted-foreground">{note()}</Text>}</If>
    </View>
  );
}

/** One of a few answers, each with a line that says what it means. `two` puts them side by side where there is room. */
export function Cards<T extends string>(props: { label: string; options: { value: T; title: string; about: string }[]; value: T; two?: boolean; disabled?: boolean; onChange: (value: T) => void }) {
  return (
    <RadioGroup accessibilityLabel={props.label} class={`gap-2 ${props.two && wide() ? "flex-row flex-wrap" : ""}`}>
      <Each of={props.options} key={(option) => option.value}>
        {(option) => {
          const on = () => props.value === option().value;
          return (
            <Radio
              checked={on()}
              disabled={props.disabled}
              onChange={() => { Haptics.selection(); props.onChange(option().value); }}
              class={`min-h-[66px] flex-row items-center gap-3 rounded-[10px] border border-border bg-card px-3.5 py-2.5 checked:border-primary checked:bg-pale/40 dark:checked:border-link ${FOCUS}`}
              style={props.two && wide() ? { width: 256 } : undefined}
            >
              <View class={`h-4 w-4 items-center justify-center rounded-full border ${on() ? "border-primary bg-primary" : "border-muted-foreground/60"}`}>
                <If when={on()}><View class="h-1.5 w-1.5 rounded-full bg-white" /></If>
              </View>
              <View class="min-w-0 shrink flex-1">
                <Text class="text-sm font-medium leading-5 text-foreground">{option().title}</Text>
                <Text class="text-[13px] leading-5 text-muted-foreground">{option().about}</Text>
              </View>
            </Radio>
          );
        }}
      </Each>
    </RadioGroup>
  );
}

/** One question over the page: a dialog in a wide window, and a sheet on a phone. `foot` holds its buttons, the main one last. */
export function Modal(props: { open: boolean; title: string; note?: string; width?: number; testID?: string; foot?: JSX.Element; onClose: () => void; children: JSX.Element }) {
  const tallest = () => Math.max(200, windowSize().height - 220);
  return (
    <If
      when={wide()}
      else={
        <Panel open={props.open} title={props.title} note={props.note} onClose={props.onClose}>
          <Scroll testID={props.testID} style={{ maxHeight: Math.max(200, windowSize().height * 0.6) }} contentClass="gap-4 px-5 pt-4" keyboardShouldPersistTaps="handled">{props.children}</Scroll>
          <If when={props.foot}><View class="flex-row flex-wrap items-center justify-end gap-2 px-5 pt-4">{props.foot}</View></If>
        </Panel>
      }
    >
      <Dialog
        open={props.open}
        onOpenChange={({ open }) => { if (!open) props.onClose(); }}
        animation="fade"
        accessibilityLabel={props.title}
        class="m-auto"
        style={{ width: props.width ?? 448 }}
        backdropClass="bg-black/35"
      >
        <View testID={props.testID} class="overflow-hidden rounded-2xl bg-card shadow-2xl shadow-black/30">
          <View class="flex-row items-start gap-3 pl-5 pr-3 pt-4">
            <View class="min-w-0 shrink flex-1 pt-1">
              <Text role="header" class="text-lg font-semibold leading-6 text-foreground">{props.title}</Text>
              <If when={props.note}><Text class="pt-1 text-[13px] leading-5 text-muted-foreground">{props.note}</Text></If>
            </View>
            <IconButton icon="x" size={16} label={t("common.close")} onPress={props.onClose} class="h-9 w-9 rounded-lg hover:bg-muted" />
          </View>
          <Scroll style={{ maxHeight: tallest() }} contentClass="gap-4 px-5 pb-1 pt-4" keyboardShouldPersistTaps="handled">{props.children}</Scroll>
          <View class="flex-row items-center justify-end gap-2 px-5 pb-5 pt-3">{props.foot}</View>
        </View>
      </Dialog>
    </If>
  );
}

/** "today", "yesterday" or the date, as part of a sentence. */
export function dayText(iso: string) {
  const day = new Date(iso);
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(day)) / 86_400_000);
  if (days === 0) return t("places.today");
  if (days === 1) return t("places.yesterday");
  return dateText(iso);
}

/** "Dec 24, 2026" */
export const dateText = (iso: string) => new Date(iso).toLocaleDateString(language(), { year: "numeric", month: "short", day: "numeric" });
