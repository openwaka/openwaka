"use client";

import { useId, useState, type ReactNode } from "react";
import { alwaysApproved } from "@waka/protocol/connector-always-approve";
import { answeredIndices, batchCopy, ROW_BREAK, type webBatchCard } from "@waka/protocol/batch-selection";
import { APPROVAL_COPY, inferApprovalLocale } from "@waka/protocol/approval-copy";
import type { Locale } from "@/lib/locale";
import { Check, ChevronDown, X } from "lucide-react";

import { cn } from "@/lib/utils";
import type { ChatPromptOption } from "@waka/protocol/web-chat";

export type ChatApprovalChoicesProps = {
  options: readonly ChatPromptOption[];
  disabled: boolean;
  selectedLabel?: string | null;
  groupLabel: string;
  onSelect: (option: ChatPromptOption) => void;
  className?: string;
};

export type ChatApprovalCardProps = ChatApprovalChoicesProps & {
  superseded?: boolean;
  heading: string;
  details: readonly string[];
  /** Still open, with its buttons off until the current reply ends. */
  paused?: boolean;
  /** Shows what the card asks and nothing to decide it with. */
  readOnly?: boolean;
};

const BASE_BUTTON =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border px-4 py-1.5 text-left text-sm leading-5 font-medium transition-colors duration-150 ease-out select-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring sm:min-h-9";

const ACTIVE_TONE: Record<ChatPromptOption["tone"], string> = {
  primary:
    "border-transparent bg-primary text-primary-foreground hover:bg-primary-hover",
  recommended:
    "border-primary/45 bg-primary/5 text-foreground hover:border-primary hover:bg-primary/10 dark:border-primary/60 dark:bg-primary/15 dark:hover:bg-primary/25",
  default:
    "border-input bg-card text-foreground hover:border-input-hover hover:bg-muted",
};

/**
 * Clickable response buttons for an open Eve approval, usage-limit check, or choice question in web chat.
 * Active buttons follow Waka's flat, rounded console controls; once clicked or superseded, all buttons lock in place.
 */
export function ChatApprovalChoices({
  options,
  disabled,
  selectedLabel = null,
  groupLabel,
  onSelect,
  className,
}: ChatApprovalChoicesProps) {
  if (options.length === 0) return null;
  // Answers that say what they mean stand below each other, so that their sentences can be compared.
  const described = options.some(({ description }) => description);

  return (
    <div
      role="group"
      aria-label={groupLabel}
      data-slot="chat-approval-choices"
      className={cn("mt-3 flex gap-2", described ? "max-w-[520px] flex-col" : "flex-wrap items-center", className)}
    >
      {options.map((option) => {
        const selected = disabled && selectedLabel === option.label;
        return (
          <button
            key={`${option.index}:${option.label}`}
            type="button"
            aria-label={option.description ? option.label : undefined}
            aria-description={option.description}
            disabled={disabled}
            data-option-index={option.index}
            data-option-tone={option.tone}
            data-selected={selected ? "true" : undefined}
            onClick={() => {
              if (!disabled) onSelect(option);
            }}
            className={cn(
              BASE_BUTTON,
              described && "w-full justify-start gap-3 py-2 sm:min-h-10",
              disabled
                ? selected
                  ? "cursor-default border-border bg-muted text-foreground"
                  : "cursor-default border-border/80 bg-transparent text-muted-foreground opacity-55"
                : cn("cursor-pointer", ACTIVE_TONE[option.tone]),
            )}
          >
            {selected && !described ? <Check aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.25} /> : null}
            {described ? (
              <span className="min-w-0 flex-1">
                <span className="block">{option.label}</span>
                {option.description ? <span className={cn("block text-2sm leading-5 font-normal", disabled || option.tone !== "primary" ? "text-muted-foreground" : "text-primary-foreground/80")}>{option.description}</span> : null}
              </span>
            ) : <span>{option.label}</span>}
            {selected && described ? <Check aria-hidden="true" className="size-4 shrink-0" strokeWidth={2.25} /> : null}
          </button>
        );
      })}
    </div>
  );
}

function approvalCardLocale(
  options: readonly ChatPromptOption[],
  heading: string,
  details: readonly string[],
): Locale {
  const first = options[0]?.label.trim().toLowerCase();
  if (first === APPROVAL_COPY.zh.approve.toLowerCase()) return "zh";
  if (first === APPROVAL_COPY["pt-BR"].approve.toLowerCase()) return "pt-BR";
  if (first === APPROVAL_COPY.de.approve.toLowerCase()) return "de";
  if (first === APPROVAL_COPY.en.approve.toLowerCase()) return "en";
  return inferApprovalLocale([heading, ...details].join("\n"));
}

type ApprovalOutcome = "approved" | "declined" | "expired";

/** The one line that replaces the buttons of an answered card. */
function ApprovalStatus({ outcome, children }: { outcome: ApprovalOutcome; children: ReactNode }) {
  const Icon = outcome === "approved" ? Check : outcome === "declined" ? X : null;
  return (
    <div
      data-slot="chat-approval-status"
      data-outcome={outcome}
      className={cn(
        "inline-flex items-center gap-1.5 text-sm leading-5 font-medium",
        // Saying no is an answer like any other, not something that went wrong.
        outcome === "approved" ? "text-success" : "text-muted-foreground",
      )}
    >
      {Icon ? <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={2.25} /> : null}
      <span>{children}</span>
    </div>
  );
}

/** A detail as `label: value`, which the server writes with a plain colon and a space in every language. */
const FIELD = /^(\p{L}[\p{L}\p{N} _/()-]{0,31}): (.+)$/u;
/** The lines of a message under its label. The server indents them, so that none of them can pass for a field of the card. */
const QUOTED = /^(\p{L}[\p{L}\p{N} _/()-]{0,31}):((?:\n(?: {2}.*)?)+)$/u;

const LABEL = "text-2sm leading-5 text-muted-foreground";
const VALUE = "text-sm leading-6 break-words whitespace-pre-wrap text-foreground";

/** One detail of a card. A message stands in a block of its own with a line beside it, so its words never look like the card's. */
function Detail({ text, quiet }: { text: string; quiet: boolean }) {
  const quoted = QUOTED.exec(text);
  if (quoted) return (
    <div>
      <p className={LABEL}>{quoted[1]}</p>
      <blockquote data-slot="chat-approval-message" className={cn(VALUE, "mt-1.5 border-l-2 border-border pl-3")}>{quoted[2]!.slice(1).replace(/^ {2}/gm, "")}</blockquote>
    </div>
  );
  const field = FIELD.exec(text);
  if (field) return <p className={VALUE}><span className={LABEL}>{field[1]}:</span> {field[2]}</p>;
  return <p className={quiet ? cn(LABEL, "break-words whitespace-pre-wrap tabular-nums") : VALUE}>{text}</p>;
}

const CARD = "max-w-[520px] rounded-xl border border-border bg-card";
/** An answered card with more lines than this closes, so it does not keep filling the page. */
const OPEN_LINES = 6;
const linesIn = (texts: readonly string[]) => texts.join("\n").split("\n").reduce((lines, line) => lines + 1 + Math.floor(line.length / 70), 0);

/** The top of a card: what it asks, then what goes for all of it, and under that where it stands. An answered card that is long opens and closes here. */
function CardHead({ heading: text, status, open, onToggle, controls }: { heading: string; status: ReactNode; open?: boolean; onToggle?: () => void; controls?: string }) {
  const [heading, ...notes] = text.split("\n");
  const words = (
    <span className="min-w-0 flex-1">
      <span className="block text-md leading-snug font-semibold break-words text-foreground">{heading}</span>
      {notes.map((note) => <span key={note} className="mt-1 block text-2sm leading-5 break-words text-muted-foreground">{note}</span>)}
      {status ? <span className="mt-1 block">{status}</span> : null}
    </span>
  );
  if (!onToggle) return <div className="flex px-4 py-3">{words}</div>;
  return (
    <button type="button" aria-expanded={open} aria-controls={open ? controls : undefined} onClick={onToggle}
      className="group flex w-full items-start gap-3 rounded-xl px-4 py-3 text-left outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring">
      {words}
      <ChevronDown aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground motion-reduce:transition-none", open && "rotate-180")} />
    </button>
  );
}

const waiting = (text: string) => <span className="text-xs leading-5 text-muted-foreground">{text}</span>;

/**
 * Structured confirmation card for approvals in web chat: bold heading, localized waiting status,
 * clearly separated detail lines, and embedded response buttons while open; once settled (live or reloaded
 * from history), replaces the buttons with a single localized outcome status (Approved / Denied / Stopped / Expired).
 * A long one then closes to its heading and that status.
 */
export function ChatApprovalCard({
  heading,
  superseded,
  details,
  options,
  disabled,
  paused = false,
  readOnly = false,
  selectedLabel = null,
  groupLabel,
  onSelect,
  className,
}: ChatApprovalCardProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (options.length === 0) return null;

  const locale = approvalCardLocale(options, heading, details);
  const copy = APPROVAL_COPY[locale];
  const settled = disabled && !paused;
  const scheduled = options[0]?.answer?.interactionId.startsWith("run-");
  // The middle button of an automation's step approves it as well.
  const outcome: ApprovalOutcome = options.some((option, i) => option.label === selectedLabel && (option.index === 1 || option.budget || option.always || (scheduled && i < options.length - 1)))
    ? "approved"
    : selectedLabel === options.at(-1)?.label
      ? "declined"
      : "expired";
  const isStopOption = scheduled || options.at(-1)?.label.trim().toLowerCase() === copy.stop.toLowerCase();
  const settledText =
    scheduled && selectedLabel ? selectedLabel : outcome === "approved"
      ? options.some(option => option.always && option.label === selectedLabel) ? alwaysApproved(locale) : copy.approved
      : outcome === "declined"
        ? (isStopOption ? copy.stopped : copy.denied)
        : superseded ? copy.superseded : copy.expired;
  const status = settled ? <ApprovalStatus outcome={outcome}>{settledText}</ApprovalStatus> : null;
  const closes = settled && linesIn(details) > OPEN_LINES;

  return (
    <div
      data-slot="chat-approval-card"
      data-state={settled ? "settled" : "open"}
      data-outcome={settled ? outcome : undefined}
      className={cn("mt-1", CARD, className)}
    >
      <CardHead heading={heading} status={closes ? status : !settled && !scheduled && !readOnly ? waiting(copy.waitingForYou) : null}
        open={open} onToggle={closes ? () => setOpen(!open) : undefined} controls={id} />
      {(closes ? open : settled || !readOnly || details.length) ? <div id={id} className="border-t border-border px-4 py-3.5">
        {details.length > 0 ? (
          <div data-slot="chat-approval-details" className="mb-3.5 flex flex-col gap-2 last:mb-0">
            {details.map((line, index) => (
              <Detail key={`${index}:${line}`} text={line} quiet={index === 0 && details.length > 1 && !line.startsWith("• ") && !line.includes("\n")} />
            ))}
          </div>
        ) : null}
        {settled ? closes ? null : status : readOnly ? null : (
          <ChatApprovalChoices
            options={options}
            disabled={disabled}
            selectedLabel={null}
            groupLabel={groupLabel}
            onSelect={onSelect}
            className="mt-0"
          />
        )}
      </div> : null}
    </div>
  );
}

/** Several items in one card, each with its own box. Once answered, marks show which ones were sent and a status replaces the buttons. */
export function BatchApprovalChoices({ card, disabled, paused = false, readOnly = false, selectedLabel = null, onSelect }: {
  card: NonNullable<ReturnType<typeof webBatchCard>>;
  disabled: boolean;
  /** Still open, with its buttons off until the current reply ends. */
  paused?: boolean;
  /** Shows what the card asks and nothing to decide it with. */
  readOnly?: boolean;
  selectedLabel?: string | null;
  onSelect: (option: ChatPromptOption) => void;
}) {
  const unescape = (row: string) => row.replace(/\\([\\`*_\[\]<>~|])/g, "$1");
  const locale = inferApprovalLocale(card.heading);
  const copy = batchCopy(card.heading, locale);
  const settled = disabled && !paused;
  const sent = settled ? answeredIndices(selectedLabel, card, locale) : null;
  const [checked, setChecked] = useState(() => card.rows.map(() => true));
  const [open, setOpen] = useState(false);
  const id = useId();
  const rows = card.rows.map((row) => row.split(ROW_BREAK).map(unescape));
  // The messages of an answered card close. Who got one and who did not stays.
  const closes = settled && linesIn(rows.flat()) > OPEN_LINES && rows.some(({ length }) => length > 1);
  const selected = checked.flatMap((on, i) => on ? [i + 1] : []);
  function submit(deny: boolean) {
    const selection = deny ? "NONE" : selected.join(",");
    if (deny) setChecked(card.rows.map(() => false));
    onSelect({ label: deny ? copy.deny : copy.sent + " " + selected.join(", "), index: deny ? 2 : 1,
      tone: deny ? "default" : "primary", answer: { interactionId: card.id.split(".")[1]!, optionId: deny ? "deny" : "approve" }, batch: { interactionId: card.id, selection, preview: JSON.stringify([card.heading, card.rows]) } });
  }
  const status = settled ? (
    <ApprovalStatus outcome={sent?.length ? "approved" : sent ? "declined" : "expired"}>
      {APPROVAL_COPY[locale][sent?.length ? "approved" : sent ? "denied" : "expired"]}{sent?.length ? ` (${sent.length}/${card.rows.length})` : null}
    </ApprovalStatus>
  ) : null;
  return (
    <fieldset disabled={disabled && !settled} aria-label={unescape(card.heading)} className={cn("mt-3 min-w-0", CARD)} data-slot="chat-batch-approval">
      <CardHead heading={unescape(card.heading)} status={closes ? status : settled || readOnly ? null : waiting(APPROVAL_COPY[locale].waitingForYou)}
        open={open} onToggle={closes ? () => setOpen(!open) : undefined} controls={id} />
      <div id={id} className="divide-y divide-border border-t border-border px-4">
        {rows.map(([head = "", ...message], i) => {
          // Who gets it, then what it is about.
          const [, to, about] = message.length ? /^(.*?) — (.*)$/.exec(head) ?? [] : [];
          return (
            <label key={i} className={cn("flex items-start gap-3 text-sm leading-6", closes && !open ? "py-2" : message.length ? "py-3.5" : "py-2.5", settled || readOnly ? "cursor-default" : "cursor-pointer")}>
              {settled ? sent?.length ? (
                <span role="img" aria-label={APPROVAL_COPY[locale][sent.includes(i + 1) ? "approved" : "denied"]} className="mt-1 shrink-0">
                  {sent.includes(i + 1) ? <Check aria-hidden="true" className="size-4 text-success" strokeWidth={2.25} />
                    : <X aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={2.25} />}
                </span>
              ) : null : readOnly ? null : (
                <span className="relative mt-1 flex size-4 shrink-0">
                  <input type="checkbox" checked={checked[i]} onChange={e => setChecked(checked.map((old, index) => index === i ? e.target.checked : old))}
                    className="peer size-4 cursor-pointer appearance-none rounded-sm border border-input-hover bg-card transition-colors outline-none checked:border-primary checked:bg-primary focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50" />
                  <Check aria-hidden className="pointer-events-none absolute inset-0 m-auto hidden size-3 text-primary-foreground peer-checked:block" strokeWidth={3} />
                </span>
              )}
              <span className="min-w-0 wrap-anywhere">
                <span className={cn("block", message.length > 0 && "font-medium")}>{i + 1}. {to ?? head}</span>
                {about ? <span className="block">{about}</span> : null}
                {message.length && (!closes || open) ? (
                  <span className="mt-1.5 flex flex-col gap-2 border-l-2 border-border pl-3">
                    {message.join("\n").split("\n\n").map((paragraph, at) => <span key={at} className="whitespace-pre-line">{paragraph}</span>)}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
      {settled ? closes ? null : <div className="border-t border-border px-4 py-3">{status}</div>
        : readOnly ? null : <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3.5">
        <button type="button" disabled={!selected.length} className={cn(BASE_BUTTON, ACTIVE_TONE.primary, "disabled:opacity-50")}
          onClick={() => submit(false)}>{copy.send} ({selected.length})</button>
        <button type="button" className={cn(BASE_BUTTON, ACTIVE_TONE.default)} onClick={() => submit(true)}>{copy.deny}</button>
      </div>}
    </fieldset>
  );
}
