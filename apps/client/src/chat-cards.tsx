import { cleanup, computed, effect, signal, Text, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Checkbox } from "nsh-ui";

import { APPROVAL_COPY, inferApprovalLocale } from "../../../packages/protocol/src/approval-copy";
import { batchCopy, ROW_BREAK } from "../../../packages/protocol/src/batch-selection";
import { plainText } from "../../../packages/protocol/src/morning-updates";
import { parseApprovalCardContent, type ChatPromptOption } from "../../../packages/protocol/src/web-chat";
import type { OpenPrompt } from "./chat";
import { Act, aside, frame, lines, named, Pair, Section, Stack, Words, wordsOf } from "./chat-parts";
import type { AwayRequest } from "./requests";
import type { Room } from "./room";
import { dense, divided, Icon, RIPPLE } from "./ui";

/** How long a card from another app takes no press after it appears. */
const ARRIVAL_MS = 700;

/** What a row of a batch is about, and what else it says. The server writes both in one line (`batchPrompt`), for Markdown. An email of several paragraphs keeps them. */
function readRow(row: string) {
  const [head = "", ...letter] = row.split(ROW_BREAK).map((line) => line.replace(/\\([\\`*_[\]<>~|])/g, "$1"));
  const [title, about, ...rest] = head.split(" — ");
  return { title, detail: [about, rest.join(" — "), letter.join("\n")].filter(Boolean).join("\n") };
}

const BatchRow = (props: { row: string }) => (
  <Pair title={readRow(props.row).title ?? ""}><If when={readRow(props.row).detail}>{(detail) => <Text class={`text-muted-foreground ${aside()}`}>{detail()}</Text>}</If></Pair>
);

/** The question of a card. On a phone it goes on from the message, and only a request that acts stands out. */
const Heading = (props: { text?: string; about?: string | null; quiet?: boolean; children?: JSX.Element }) => (
  <View class={dense() ? "px-4 py-3" : ""}>
    <If when={props.about}>{(about) => <Text class="pb-1 text-xs leading-[18px] text-muted-foreground">{about()}</Text>}</If>
    <Text role="header" class={`text-foreground ${dense() ? "text-[15px] font-semibold leading-[22px]" : props.quiet ? "text-base leading-[25px]" : "text-[17px] font-semibold leading-6"}`}>{props.text}</Text>
    {props.children}
  </View>
);

/**
 * One line that names something and then says it. A web address and a time of day (`Every day 08:30`) have a colon too, and a line of
 * several terms (`Create · Branch: main`) stays whole, or its first part would seem to name the rest.
 */
const NAMED = /^((?:[^:：·\n]|(?<=\d)[:：](?=\d)){1,40})(?:(?<!\d)[:：]|[:：](?!\d))\s*(?!\/\/)([^·\n]+)$/;

/** What a card says about the request, line by line as the server wrote it. */
const Details = (props: { of: string[] }) => (
  <If when={props.of.length}>
    <Section>
      <View class={lines()}>
        <Each of={props.of} key="index">
          {(detail, index) => (
            <If
              when={NAMED.exec(detail())}
              else={<View class={dense() ? "" : `px-4 py-3 ${divided(index())}`}><If when={dense()} else={<Text class="select-text text-[15px] leading-[22px] text-foreground">{detail()}</Text>}><Words document={wordsOf(detail())} class="text-sm leading-[22px] text-foreground" /></If></View>}
            >
              {(parts) => (
                <If when={dense()} else={<Pair title={parts()[1]!} index={index()}><Text class={`select-text text-muted-foreground ${aside()}`}>{parts()[2]}</Text></Pair>}>
                  {/* What the person checks before they agree is the address or the amount, and not its name. */}
                  <View>
                    <Text class="text-[13px] leading-5 text-muted-foreground">{parts()[1]}</Text>
                    <Words document={wordsOf(parts()[2]!)} class="text-sm leading-[22px] text-foreground" />
                  </View>
                </If>
              )}
            </If>
          )}
        </Each>
      </View>
    </Section>
  </If>
);

/** What stands under a question or its details: on a computer it goes on from the details, and has a line over it without them. */
const under = (goesOn: boolean) => !dense() ? "" : goesOn ? "px-4 pb-3.5" : "border-t border-border px-4 py-3.5";

/** The request that waits for the person, whole, with every answer the server offers. */
export function Decision(props: { room: Room; open: OpenPrompt | AwayRequest }) {
  const id = computed(() => props.open.id);
  /** Rows of a batch the person left out, from 1. */
  const left = signal<number[]>([]);
  effect(() => { id(); left.set([]); });
  const batch = () => props.open.batch;
  const copy = () => batchCopy(batch()?.heading ?? "", inferApprovalLocale(batch()?.heading));
  const chosen = () => batch()?.rows.map((_, index) => index + 1).filter((row) => !left().includes(row)) ?? [];
  const options = () => props.open.prompt.options;
  const { requests } = props.room;
  /** Set when the request comes from another app. */
  const away = () => "from" in props.open ? props.open : null;
  /** These cards appear by themselves, where the last one was. A tap meant for that must not approve them. */
  const arriving = signal(true);
  effect(() => {
    id();
    arriving.set(true);
    const timer = setTimeout(() => arriving.set(false), ARRIVAL_MS);
    cleanup(() => clearTimeout(timer));
  });
  const busy = () => Boolean(away()) && (arriving() || requests?.answering() !== null);

  function answer(option: ChatPromptOption) {
    const request = away();
    if (!request) return props.room.answer(option);
    Haptics.impact("medium");
    void requests?.answer(request, option);
  }

  function answerBatch(rows: number[]) {
    const { id: interactionId, heading, rows: all } = batch()!;
    answer({
      index: rows.length ? 1 : 2, tone: rows.length ? "primary" : "default",
      label: rows.length ? `${copy().sent} ${rows.join(", ")}` : copy().deny,
      answer: { interactionId: interactionId.split(".")[1]!, optionId: rows.length ? "approve" : "deny" },
      batch: { interactionId, selection: rows.join(",") || "NONE", preview: JSON.stringify([heading, all]) },
    });
  }

  const answerable = () => Boolean(batch()) || options().length > 0;
  return (
    <Stack testID="approval">
      <Heading text={props.open.card?.heading} about={away() ? t("decision.from", { app: away()!.from }) : props.open.about}>
        <If when={dense() && answerable()}><Text class="text-xs leading-[18px] text-muted-foreground">{t("chat.waits")}</Text></If>
      </Heading>
      <Details of={props.open.card?.details ?? []} />
      <If when={batch()}>
        <Section>
          <Each of={batch()?.rows ?? []} key="index">
            {(row, index) => (
              <Checkbox
                checked={!left().includes(index() + 1)}
                accessibilityLabel={[readRow(row()).title, readRow(row()).detail].filter(Boolean).join(", ")}
                size={dense() ? "md" : "lg"}
                onChange={({ checked }) => {
                  Haptics.selection();
                  left.update((rows) => checked ? rows.filter((other) => other !== index() + 1) : [...rows, index() + 1]);
                }}
                class={`flex-row-reverse items-center gap-3 px-4 hover:bg-row-hover ${dense() ? "min-h-11 py-2.5" : "min-h-14 py-3"} ${divided(index())}`}
                labelClass="shrink flex-1"
              >
                <BatchRow row={row()} />
              </Checkbox>
            )}
          </Each>
        </Section>
      </If>
      <View class={`gap-3 ${under(!batch() && Boolean(props.open.card?.details.length))}`}>
        <If when={away() && !options().length}><Text class={`text-foreground ${dense() ? "text-sm leading-[22px]" : "text-[15px] leading-[23px]"}`}>{t("decision.elsewhere", { app: away()?.from ?? "" })}</Text></If>
        <If when={requests?.failed() === props.open.id}><Text role="alert" class={`text-destructive ${aside()}`}>{t("decision.failed", { app: away()?.from ?? "" })}</Text></If>
        <If when={answerable()}>
          <View class={`flex-row flex-wrap ${dense() ? "gap-2" : "gap-2.5"}`}>
            <If when={batch()}>
              <Act solid label={`${copy().send} (${chosen().length})`} disabled={busy() || !chosen().length} onPress={() => answerBatch(chosen())} />
              <Act label={copy().deny} disabled={busy()} onPress={() => answerBatch([])} />
            </If>
            <Each of={batch() ? [] : options()} key="index">
              {(option, index) => <Act solid={!index()} label={option().label} disabled={busy()} onPress={() => answer(option())} />}
            </Each>
          </View>
        </If>
      </View>
    </Stack>
  );
}

/** How a request ended, or the answer that the person chose. */
function Outcome(props: { icon: "check" | "x" | null; good: boolean; text: string }) {
  return (
    <View class="flex-row items-center gap-2">
      <If when={props.icon}>{(icon) => <Icon name={icon()} size={16} class={props.good ? "tint-success" : "tint-muted-foreground"} />}</If>
      <Text testID="decision" class={`shrink ${named()} ${props.good ? "text-foreground" : "text-muted-foreground"}`}>{props.text}</Text>
    </View>
  );
}

/** A request that no longer waits: what it asked for, and how it ended. */
export function Settled(props: {
  card: { heading: string; details: string[] };
  batch: { rows: string[]; sent: number[] | null; copy: (typeof APPROVAL_COPY)[keyof typeof APPROVAL_COPY] } | null;
  how: { outcome: string; label: string } | null;
}) {
  return (
    <Stack>
      <Heading text={props.card.heading} />
      <Details of={props.card.details} />
      <If when={props.batch}>
        <Section>
          <Each of={props.batch?.rows ?? []} key="index">
            {(row, index) => {
              const sent = () => props.batch?.sent?.includes(index() + 1);
              return (
                <View class={`flex-row gap-2 px-4 ${dense() ? "py-2.5" : "py-3"} ${divided(index())}`}>
                  <If when={props.batch?.sent?.length}>
                    <View accessible role="image" accessibilityLabel={sent() ? props.batch?.copy.approved : props.batch?.copy.denied} class="h-5 justify-center">
                      <Icon name={sent() ? "check" : "x"} size={16} class={sent() ? "tint-success" : "tint-muted-foreground"} />
                    </View>
                  </If>
                  <View class="shrink flex-1"><BatchRow row={row()} /></View>
                </View>
              );
            }}
          </Each>
        </Section>
      </If>
      <If when={props.how}>
        {(how) => <View class={under(props.card.details.length > 0 && !props.batch)}><Outcome good={how().outcome === "approved"} icon={how().outcome === "approved" ? "check" : how().outcome === "expired" ? null : "x"} text={how().label} /></View>}
      </If>
    </Stack>
  );
}

/** One of several open requests, which waits for a press while the latest stands in full under the conversation. The one that stands there is `picked`: a press leads to it. */
export const Waits = (props: { card: { heading: string; details: string[] }; picked?: boolean; onPress: () => void }) => (
  <Button
    testID="request" selected={props.picked} onPress={props.onPress} android={RIPPLE}
    class={`w-full max-w-[520px] flex-row items-center gap-3 px-4 py-3 hover:bg-row-hover active:bg-muted focus-visible:ring-2 focus-visible:ring-link ${frame()} selected:border-link/40 selected:bg-pale/40`}
  >
    <View class="shrink flex-1">
      <Pair title={props.card.heading}>
        <If when={props.picked ? t("chat.answer_below") : props.card.details[0]}>{(detail) => <Text class={`${props.picked ? "text-link" : "text-muted-foreground"} ${aside()}`}>{detail()}</Text>}</If>
      </Pair>
    </View>
    <Icon name={props.picked ? "chevronDown" : "chevronRight"} size={dense() ? 16 : 18} class={props.picked ? "tint-link" : "tint-muted-foreground"} />
  </Button>
);

/** What begins something other than a plain line, or needs more than plain text. */
const RICH = /^\s*(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>|\||```|~~~)|\]\(|https?:\/\//;

/** A question that ends a message: its last paragraph, whose first line asks it. Null when that needs more than a card's plain lines. */
export function questionOf(body: string) {
  const { intro, heading, details } = parseApprovalCardContent(body);
  if (!heading || heading.length > 160 || [heading, ...details].some((line) => RICH.test(line))) return null;
  return { intro, heading: plainText(heading), details: details.map(plainText) };
}

/** Answers this short stand beside each other. */
const SHORT = { most: 4, chars: 28 };

/**
 * A question with its answers, and later with the one that the person chose. Setall's proposal comes first: of two answers that is
 * the first one, and of more only one that the server recommends.
 */
export function Question(props: { asked: { heading: string; details: string[] } | null; options: ChatPromptOption[]; chosen: string | null; onAnswer: (option: ChatPromptOption) => void }) {
  const short = () => props.options.length <= SHORT.most && props.options.every(({ label }) => label.length <= SHORT.chars);
  const solid = (option: ChatPromptOption, index: number) => option.tone !== "default" || props.options.length === 2 && !index && props.options.every(({ tone }) => tone === "default");
  const detailed = () => Boolean(props.asked?.details.length);
  const foot = () => props.asked ? under(detailed()) : dense() ? "px-4 py-3.5" : "";
  return (
    <Stack testID="question">
      <If when={props.asked}>{(asked) => <Heading quiet text={asked().heading} />}</If>
      <Details of={props.asked?.details ?? []} />
      <If when={props.options.length && short()}>
        <View class={`flex-row flex-wrap ${dense() ? "gap-2" : "gap-2.5"} ${foot()}`}>
          <Each of={props.options} key="index">{(option, index) => <Act solid={solid(option(), index())} label={option().label} onPress={() => props.onAnswer(option())} />}</Each>
        </View>
      </If>
      <If when={props.options.length && !short()}>
        <Section>
          <Each of={props.options} key="index">
            {(option, index) => (
              <Button
                onPress={() => props.onAnswer(option())} android={RIPPLE}
                class={`flex-row items-center gap-3 px-4 hover:bg-row-hover active:bg-muted focus-visible:ring-2 focus-visible:ring-link ${dense() ? "min-h-11 py-2.5" : "min-h-[66px] py-2.5"} ${divided(index())}`}
              >
                <Text class={`shrink flex-1 text-foreground ${named()}`}>{option().label}</Text>
                <Icon name="chevronRight" size={dense() ? 16 : 18} class="tint-muted-foreground" />
              </Button>
            )}
          </Each>
        </Section>
      </If>
      <If when={props.chosen}>{(chosen) => <View class={foot()}><Outcome good icon="check" text={chosen()} /></View>}</If>
    </Stack>
  );
}
