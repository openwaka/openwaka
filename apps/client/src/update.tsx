import { computed, fontScale, Scroll, signal, Text, View, type JSX } from "nsh";
import { TextView, type TextViewBlock, type TextViewCodeBlock, type TextViewDocument, type TextViewInline } from "nsh/base";
import { t } from "nsh/i18n";

import type { Report } from "../../../packages/protocol/src/morning-updates";
import { aside, Box, CopyButton, lines, Pair, Words, wordsOf } from "./chat-parts";
import type { Copied } from "./copying";
import { dayName } from "./jobs";
import { Logo } from "./services";
import { dense, Icon, TextButton } from "./ui";

/** One thing worth knowing: what it is, and a line about it. */
type Point = { title: string; about: TextViewInline[] };
/** A part of a reply: text, or points that stand in a box of rows. */
export type Part = { text: TextViewDocument } | { points: Point[] };

/** Table columns are measured at the normal text size, so large text would break numbers in two. */
export const roomyCell = () => fontScale() > 1 ? { minWidth: 92 * fontScale() } : null;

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

/** What a part of a message needs: `whole` gives the message for its menu. */
type Within = { whole?: () => string | Copied; onLink: (url: string) => void };

/** Points one under another, each with its line. */
const PointRows = (props: Within & { of: Point[] }) => (
  <Each of={props.of} key="index">
    {(point, index) => (
      <Pair title={point().title} index={index()} whole={props.whole}>
        <If when={point().about.length}>
          <Words
            document={{ blocks: [{ type: "paragraph", content: point().about }] }}
            whole={props.whole}
            class={`text-muted-foreground ${aside()}`}
            classes={{ link: "text-link" }}
            onLinkPress={({ url }) => props.onLink(url)}
          />
        </If>
      </Pair>
    )}
  </Each>
);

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

/** How a reply reads. */
export const prose = () => `gap-3 text-foreground ${dense() ? "text-[15px] leading-6" : "text-base leading-[25px]"}`;
export const proseParts = () => ({
  link: "text-link", strong: "font-semibold",
  heading: "pt-1 font-semibold", heading1: "text-lg leading-7", heading2: "text-base leading-6", heading3: "text-[15px] leading-6",
  list: "gap-1", listMarker: "text-muted-foreground",
  blockquote: "border-border text-muted-foreground",
  code: "rounded-xs bg-muted text-sm", rule: "bg-border",
  codeBlockCode: "text-[13px] leading-5",
  // The frame has round corners, so the lines of the grid at its edges go: it draws none at its start, and its last ones are under the frame.
  table: "overflow-hidden rounded-xl border border-border bg-card", tableScroll: "-mr-px", tableGrid: "-mb-px border-l-0 border-t-0 border-border", tableCell: "text-sm leading-5", tableHeaderCell: "text-[13px] font-medium leading-5 text-muted-foreground",
});

/** Code under a line that names its language and copies it. A long line goes on to the side, where it fades as long as there is more of it. */
export function CodeBlock(props: { of: TextViewCodeBlock; whole?: () => string | Copied }) {
  const [at, room, wide] = [signal(0), signal(0), signal(0)];
  return (
    <View testID="code" class="overflow-hidden rounded-xl border border-border bg-card">
      <View class={`flex-row items-center justify-between border-b border-border bg-muted/60 pl-4 ${dense() ? "h-9 pr-2" : "min-h-11"}`}>
        <Text class="text-xs text-muted-foreground">{props.of.language ?? ""}</Text>
        <CopyButton text={() => props.of.code} />
      </View>
      <View>
        <Scroll horizontal testID="code-lines" onScroll={({ offset }) => at.set(offset.x)} onLayout={({ bounds }) => room.set(bounds.size.width)}>
          <View onLayout={({ bounds }) => wide.set(bounds.size.width)}>
            <Words document={{ blocks: [{ type: "codeBlock", ...props.of }] }} whole={props.whole} codeBlockScrollbar={false} classes={{ codeBlock: "rounded-none border-0 bg-transparent", codeBlockCode: "text-[13px] leading-5" }} />
          </View>
        </Scroll>
        <If when={wide() - room() - at() > 1}><View testID="code-more" class="pointer-events-none absolute inset-y-0 right-0 w-6 bg-linear-to-l from-card to-card/0" /></If>
      </View>
    </View>
  );
}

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

/** How tall the largest bar beside a figure is. */
const CHART = 73;

/** The days of a report beside its figure: one bar for each, the news last. */
function Chart(props: { of: Report["days"] }) {
  const most = computed(() => Math.max(...props.of.map(({ value }) => value), 1));
  const last = () => props.of.length - 1;
  const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
  const same = (index: number) => index === 0 && weekday(props.of[0]!.day) === weekday(props.of[last()]!.day);
  return (
    <View accessible role="image" accessibilityLabel={t("update.days", { count: props.of.length })} class="max-w-[164px] shrink flex-1 flex-row items-end gap-[5px]" style={{ height: CHART }}>
      <Each of={props.of} key="index">
        {(bar, index) => (
          <View
            class={`max-w-4 flex-1 rounded-xs ${index() === last() ? "bg-primary" : same(index()) ? "bg-[#9aa5ee] dark:bg-[#5363d8]" : "bg-[#e1e4f6] dark:bg-[#2c3050]"}`}
            style={{ height: Math.max(LEAST, CHART * bar().value / most()) }}
          />
        )}
      </Each>
    </View>
  );
}

/**
 * A report. A computer shows it as one card: its figure with the days beside it, what is worth knowing, and at its foot when the
 * next one comes. A phone shows them one under another. `service` is where the figure is from. On a computer, text among the points
 * stays under the card.
 */
export function ReportCard(props: Within & { of: Report; parts: Part[]; service?: string | null; foot?: JSX.Element }) {
  if (!dense()) return <><Headline of={props.of} /><Parts of={props.parts} onLink={props.onLink} />{props.foot}</>;
  const points = computed(() => props.parts.flatMap((part) => "points" in part ? part.points : []));
  const rest = computed(() => props.parts.filter((part) => "text" in part));
  return (
    <>
      <Box testID="update">
        <View class="flex-row items-end justify-between gap-4 p-4">
          <View class="shrink">
            <View class="flex-row items-center gap-2">
              <If when={props.service}>{(service) => <Logo bare service={service()} size={18} />}</If>
              <Text class={`shrink text-muted-foreground ${aside()}`}>{props.of.lead}</Text>
            </View>
            <Words role="header" document={wordsOf(props.of.headline)} whole={props.whole} class={`font-semibold tabular-nums tracking-tight text-foreground ${props.of.headline.length > 16 ? "text-lg leading-7" : "text-[30px] leading-[41px]"}`} />
            <If when={props.of.note}><Text class={`text-muted-foreground ${aside()}`}>{props.of.note}</Text></If>
          </View>
          <If when={props.of.days.length}><Chart of={props.of.days} /></If>
        </View>
        <If when={points().length}><View class={`border-t border-border ${lines()}`}><PointRows of={points()} whole={props.whole} onLink={props.onLink} /></View></If>
        <If when={props.foot}><View class="border-t border-border px-4 py-3">{props.foot}</View></If>
      </Box>
      <Parts of={rest()} whole={props.whole} onLink={props.onLink} />
    </>
  );
}

/** When the next report comes, and the way to change that. */
export const ReportFoot = (props: { text: string; action?: { label: string; about?: string; onPress: () => void } }) => (
  <View class={`flex-row items-center ${dense() ? "flex-wrap gap-x-3 gap-y-1" : "gap-2.5 px-0.5"}`}>
    <If when={!dense()}><Icon name="clock" size={18} class="tint-muted-foreground" /></If>
    <Text class={`shrink text-muted-foreground ${aside()} ${dense() ? "" : "flex-1"}`}>{props.text}</Text>
    <If when={props.action}>{(action) => <TextButton label={action().label} about={action().about} onPress={() => action().onPress()} />}</If>
  </View>
);

/** The text and the points of a reply, one under another. */
export function Parts(props: Within & { of: Part[] }) {
  return (
    <Each of={props.of} key="index">
      {(part) => {
        const points = () => { const shown = part(); return "points" in shown ? shown.points : null; };
        const text = () => { const shown = part(); return "text" in shown ? shown.text : null; };
        return (
          <If
            when={points()}
            else={
              // The room over a heading parts it from what it follows. The first one follows nothing, and stands beside Setall's mark.
              <Words
                document={text()} whole={props.whole} class={`${prose()} ${text()?.blocks[0]?.type === "heading" ? "-mt-1" : ""}`} classes={proseParts()} styles={{ tableCell: roomyCell() }}
                renderCodeBlock={(code) => <CodeBlock of={code} whole={props.whole} />} onLinkPress={({ url }) => props.onLink(url)}
              />
            }
          >
            {(of) => <Box class={lines()}><PointRows of={of()} whole={props.whole} onLink={props.onLink} /></Box>}
          </If>
        );
      }}
    </Each>
  );
}
