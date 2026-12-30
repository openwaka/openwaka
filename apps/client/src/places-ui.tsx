import { Scroll, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import {
  Empty, EmptyContent, EmptyDescription, EmptyHeader, Field, FieldContent, FieldDescription, FieldLabel, FieldTitle, RadioGroup, RadioGroupItem, Skeleton, Tabs, TabsList, TabsTrigger,
} from "nsh-ui";

import { language } from "./session";
import { Card, Chip, dense, divided, Panel, panelHeight, SectionTitle, wide } from "./ui";

/* What several pages of the sidebar repeat, made of the component library and the parts of `ui.tsx`. */

/** Pages with grids and tables: any window of a computer, and a wide one elsewhere. A phone has pages of its own. */
export const roomy = () => dense() || wide();

/** The words under a name or a title. */
export const small = () => dense() ? "text-[13px] leading-[18px]" : "text-sm leading-5";
/** The name in a row. */
export const named = () => dense() ? "text-sm font-medium" : "text-base font-semibold leading-[22px]";

/** The sides of a panel, for its words, and for its fields and buttons, which a phone lets reach further out. */
export const inset = () => dense() ? "px-5" : "px-6";
export const edge = () => dense() ? "px-5" : "px-4";

/** A part of a page under a title of its own, with one line about it. */
export const Section = (props: { title: string; note?: string; testID?: string; children: JSX.Element }) => (
  <View testID={props.testID}>
    <SectionTitle text={props.title} />
    <If when={props.note}><Text class={`-mt-2 pb-3 text-pretty text-muted-foreground ${small()}`}>{props.note}</Text></If>
    {props.children}
  </View>
);

/** What a part of a page says in the place of its rows. */
export const Nothing = (props: { text: string; onRetry?: () => void }) => (
  <Empty class="flex-none border border-border py-7">
    <EmptyHeader><EmptyDescription>{props.text}</EmptyDescription></EmptyHeader>
    <If when={props.onRetry}>{(retry) => <EmptyContent><Chip label={t("common.retry")} onPress={() => retry()()} /></EmptyContent>}</If>
  </Empty>
);

/** Rows that are still on their way. */
export const WaitingRows = (props: { rows?: number; class?: string }) => (
  <Card class={props.class}>
    <Each of={Array.from({ length: props.rows ?? 4 }, (_, index) => index)}>
      {(row) => (
        <View accessibilityElementsHidden class={`h-[62px] flex-row items-center gap-3.5 px-5 ${divided(row())}`}>
          <Skeleton class="h-8 w-8 rounded-full" />
          <View class="gap-2">
            <Skeleton class="h-3 rounded-full" style={{ width: 120 + row() % 3 * 32 }} />
            <Skeleton class="h-2.5 w-24 rounded-full" />
          </View>
        </View>
      )}
    </Each>
  </Card>
);

/** The views of one list, side by side, each with how much it holds. */
export function Views<T extends string>(props: { label: string; options: { value: T; label: string; count?: number }[]; value: T; onChange: (value: T) => void }) {
  return (
    <Tabs value={props.value} onChange={({ value }) => { Haptics.selection(); props.onChange(value as T); }} class="flex-none self-start">
      <TabsList role="radiogroup" accessibilityLabel={props.label}>
        <Each of={props.options} key={(option) => option.value}>
          {(option) => <TabsTrigger value={option().value} count={option().count === undefined ? null : String(option().count)} countClass="text-xs">{option().label}</TabsTrigger>}
        </Each>
      </TabsList>
    </Tabs>
  );
}

/** One of a few answers, each with a line that says what it means. `two` puts them side by side where there is room. */
export function Choices<T extends string>(props: { label: string; options: { value: T; title: string; about: string }[]; value: T; two?: boolean; disabled?: boolean; onChange: (value: T) => void }) {
  const beside = () => props.two && wide();
  return (
    <RadioGroup
      value={props.value}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onChange={({ value }) => { Haptics.selection(); props.onChange(value as T); }}
      class={beside() ? "-m-1 flex-row flex-wrap gap-0" : "gap-2"}
    >
      <Each of={props.options} key={(option) => option.value}>
        {(option) => (
          <View class={beside() ? "w-1/2 p-1" : "w-full"}>
            <FieldLabel class={dense() ? "" : "rounded-[14px]"}>
              <Field orientation="horizontal">
                <RadioGroupItem value={option().value} accessibilityLabel={option().title} />
                <FieldContent>
                  <FieldTitle>{option().title}</FieldTitle>
                  <FieldDescription class={`font-normal ${dense() ? "text-[13px]" : ""}`}>{option().about}</FieldDescription>
                </FieldContent>
              </Field>
            </FieldLabel>
          </View>
        )}
      </Each>
    </RadioGroup>
  );
}

/** A panel with something to fill in or to choose. `foot` holds its buttons, the main one last: at the right on a computer, and on a phone above the others. */
export const FormPanel = (props: { open: boolean; title: string; note?: string; size?: number; testID?: string; foot?: JSX.Element; onClose: () => void; children: JSX.Element }) => (
  <Panel open={props.open} title={props.title} note={props.note} size={props.size} onClose={props.onClose}>
    <View testID={props.testID}>
      <Scroll style={{ maxHeight: panelHeight() }} contentClass="gap-4 px-5 pb-1 pt-4" keyboardShouldPersistTaps="handled">{props.children}</Scroll>
      <If when={props.foot}><View class={dense() ? "flex-row items-center justify-end gap-2 px-5 pb-1 pt-4" : "flex-col-reverse gap-2 px-4 pt-4"}>{props.foot}</View></If>
    </View>
  </Panel>
);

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
