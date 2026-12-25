import { computed, Text, View } from "nsh";
import { TextView, type TextViewBlock, type TextViewDocument, type TextViewInline } from "nsh/base";
import { t } from "nsh/i18n";

import type { Report } from "../../../packages/protocol/src/morning-updates";
import { dayName } from "./jobs";
import { Card, divided } from "./ui";

/** One thing worth knowing: what it is, and a line about it. */
type Point = { title: string; about: TextViewInline[] };
/** A part of a reply: text, or points that stand in a box of rows. */
type Part = { text: TextViewDocument } | { points: Point[] };

const plain = (content: TextViewInline[]) => TextView.plainText({ blocks: [{ type: "paragraph", content }] }).trim();

/** The points of a list whose every item begins with what it is about, in bold. */
function pointsOf(block: TextViewBlock): Point[] | null {
  if (block.type !== "list" || block.ordered || block.items.length < 2) return null;
  const points = block.items.map(({ checked, children: [first, ...more] }): Point | null => {
    if (checked !== undefined || more.length || first?.type !== "paragraph") return null;
    const [head, ...rest] = first.content;
    if (head?.type !== "strong") return null;
    const about = [...rest];
    while (about[0]?.type === "break") about.shift();
    // What joins the two in a sentence has no place at the start of a line of its own.
    if (about[0]?.type === "text") about[0] = { type: "text", text: about[0].text.replace(/^\s*(?:[:：,，.。–—-]\s*)?/, "") };
    return { title: plain(head.content).replace(/[:：.。]$/, ""), about };
  });
  return points.every((point) => point !== null) ? points : null;
}

/** A reply in the parts it is shown in. */
export function partsOf({ blocks, footnotes }: TextViewDocument): Part[] {
  const parts: Part[] = [];
  let text: TextViewBlock[] = [];
  const flush = () => { if (text.length) parts.push({ text: { blocks: text, footnotes } }); text = []; };
  for (const block of blocks) {
    const points = pointsOf(block);
    if (!points) { text.push(block); continue; }
    flush();
    parts.push({ points });
  }
  flush();
  return parts;
}

function Points(props: { of: Point[]; onLink: (url: string) => void }) {
  return (
    <Card>
      <Each of={props.of} key="index">
        {(point, index) => (
          <View class={`gap-0.5 px-4 py-3 ${divided(index())}`}>
            <Text class="select-text text-base font-semibold leading-[22px] text-foreground">{point().title}</Text>
            <If when={point().about.length}>
              <TextView
                document={{ blocks: [{ type: "paragraph", content: point().about }] }}
                selectable
                class="text-[15px] leading-[21px] text-muted-foreground"
                classes={{ link: "text-link" }}
                onLinkPress={({ url }) => props.onLink(url)}
              />
            </If>
          </View>
        )}
      </Each>
    </Card>
  );
}

/** How tall the bar of the largest day is, and the least a day gets. */
const TALLEST = 98;
const LEAST = 6;

/** One bar for each day. The last is the news, and the first is the same weekday before it. */
function Bars(props: { of: Report["days"] }) {
  const most = computed(() => Math.max(...props.of.map(({ value }) => value), 1));
  const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
  const last = () => props.of.length - 1;
  return (
    <View accessible role="image" accessibilityLabel={t("update.days", { count: props.of.length })} class="flex-row items-end gap-2">
      <Each of={props.of} key="index">
        {(bar, index) => {
          const same = () => index() === 0 && weekday(bar().day) === weekday(props.of[last()]!.day);
          return (
            <View class="flex-1 items-center gap-2">
              <View
                class={`w-full rounded-lg ${index() === last() ? "bg-primary" : same() ? "bg-[#9aa5ee] dark:bg-[#5363d8]" : "bg-[#e3e4f6] dark:bg-[#2c3050]"}`}
                style={{ height: Math.max(LEAST, TALLEST * bar().value / most()) }}
              />
              <Text maxFontSizeMultiplier={1.2} class={`text-[13px] ${index() === last() ? "font-bold text-foreground" : "text-muted-foreground"}`}>{dayName(weekday(bar().day), "narrow")}</Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export const PROSE = "gap-3 text-base leading-[25px] text-foreground";
export const PROSE_PARTS = { link: "text-link", heading: "font-semibold", heading1: "text-xl", heading2: "text-lg", heading3: "text-base", codeBlock: "rounded-2xl bg-muted", tableGrid: "border-border" };

/** The number of a report, what it means, and its days. `large` stands at the head of a page. */
export function Headline(props: { of: Report; large?: boolean }) {
  const size = () => !props.large ? "text-[34px] leading-[42px]" : props.of.headline.length > 16 ? "text-[36px] leading-[44px]" : props.of.headline.length > 9 ? "text-[42px] leading-[50px]" : "text-[56px] leading-[62px]";
  return (
    <View testID="update" class={props.large ? "gap-5" : "gap-4"}>
      <View>
        <Text class={`text-foreground/80 ${props.large ? "text-lg leading-6" : "text-base leading-6"}`}>{props.of.lead}</Text>
        <Text role="header" maxFontSizeMultiplier={1.3} class={`select-text text-pretty font-bold tracking-tight text-foreground ${size()}`} style={{ fontVariant: ["tabular-nums"] }}>{props.of.headline}</Text>
        <If when={props.of.note}><Text class="pt-1 text-base leading-6 text-muted-foreground">{props.of.note}</Text></If>
      </View>
      <If when={props.of.days.length}><Bars of={props.of.days} /></If>
    </View>
  );
}

/** The text and the points of a reply, one under another. */
export function Parts(props: { of: Part[]; onLink: (url: string) => void }) {
  return (
    <Each of={props.of} key="index">
      {(part) => {
        const points = () => { const shown = part(); return "points" in shown ? shown.points : null; };
        const text = () => { const shown = part(); return "text" in shown ? shown.text : null; };
        return (
          <If when={points()} else={<TextView document={text()} selectable class={PROSE} classes={PROSE_PARTS} onLinkPress={({ url }) => props.onLink(url)} />}>
            {(of) => <Points of={of()} onLink={props.onLink} />}
          </If>
        );
      }}
    </Each>
  );
}
