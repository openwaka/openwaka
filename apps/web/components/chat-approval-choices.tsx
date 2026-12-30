"use client";

import { useState, type ReactNode } from "react";
import { alwaysApproved } from "@waka/protocol/connector-always-approve";
import { answeredIndices, batchCopy, ROW_BREAK, type webBatchCard } from "@waka/protocol/batch-selection";
import { APPROVAL_COPY, inferApprovalLocale } from "@waka/protocol/approval-copy";
import type { Locale } from "@/lib/locale";
import { Check, X } from "lucide-react";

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

  return (
    <div
      role="group"
      aria-label={groupLabel}
      data-slot="chat-approval-choices"
      className={cn("mt-3 flex flex-wrap items-center gap-2", className)}
    >
      {options.map((option) => {
        const selected = disabled && selectedLabel === option.label;
        return (
          <button
            key={`${option.index}:${option.label}`}
            type="button"
            disabled={disabled}
            data-option-index={option.index}
            data-option-tone={option.tone}
            data-selected={selected ? "true" : undefined}
            onClick={() => {
              if (!disabled) onSelect(option);
            }}
            className={cn(
              BASE_BUTTON,
              disabled
                ? selected
                  ? "cursor-default border-border bg-muted text-foreground"
                  : "cursor-default border-border/80 bg-transparent text-muted-foreground opacity-55"
                : cn("cursor-pointer", ACTIVE_TONE[option.tone]),
            )}
          >
            {selected ? <Check aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.25} /> : null}
            <span>{option.label}</span>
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
        outcome === "approved" ? "text-success" : outcome === "declined" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {Icon ? <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={2.25} /> : null}
      <span>{children}</span>
    </div>
  );
}

/**
 * Structured confirmation card for approvals in web chat: bold heading, localized waiting status,
 * clearly separated detail lines, and embedded response buttons while open; once settled (live or reloaded
 * from history), replaces the buttons with a single localized outcome status (Approved / Denied / Stopped / Expired).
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

  return (
    <div
      data-slot="chat-approval-card"
      data-state={settled ? "settled" : "open"}
      data-outcome={settled ? outcome : undefined}
      className={cn("mt-1 max-w-[520px] rounded-xl border border-border bg-card", className)}
    >
      <div className="px-4 py-3">
        <p className="text-[15px] leading-snug font-semibold break-words text-foreground">{heading}</p>
        {!settled && !scheduled && !readOnly ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy.waitingStatus}</p> : null}
      </div>
      {settled || !readOnly || details.length ? <div className="border-t border-border px-4 py-3.5">
        {details.length > 0 ? (
          <div data-slot="chat-approval-details" className="mb-3.5 flex flex-col gap-2 last:mb-0">
            {details.map((line, index) => (
              <p
                key={`${index}:${line}`}
                className={cn(
                  "break-words whitespace-pre-wrap",
                  index === 0 && details.length > 1 && !line.startsWith("• ") && !line.includes("\n")
                    ? "text-[13px] leading-5 text-muted-foreground tabular-nums"
                    : "text-sm leading-6 text-foreground",
                )}
              >
                {line}
              </p>
            ))}
          </div>
        ) : null}
        {settled ? (
          <ApprovalStatus outcome={outcome}>{settledText}</ApprovalStatus>
        ) : readOnly ? null : (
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
  const selected = checked.flatMap((on, i) => on ? [i + 1] : []);
  function submit(deny: boolean) {
    const selection = deny ? "NONE" : selected.join(",");
    if (deny) setChecked(card.rows.map(() => false));
    onSelect({ label: deny ? copy.deny : copy.sent + " " + selected.join(", "), index: deny ? 2 : 1,
      tone: deny ? "default" : "primary", answer: { interactionId: card.id.split(".")[1]!, optionId: deny ? "deny" : "approve" }, batch: { interactionId: card.id, selection, preview: JSON.stringify([card.heading, card.rows]) } });
  }
  return (
    <fieldset disabled={disabled} className="mt-3 min-w-0" data-slot="chat-batch-approval">
      <legend className="whitespace-pre-line font-medium">{unescape(card.heading)}</legend>
      <div className="mt-2 divide-y divide-border">
        {card.rows.map((row, i) => {
          // Split before unescaping: "<br>" written in a message is still escaped here.
          const [head, ...message] = row.split(ROW_BREAK).map(unescape);
          return (
            <label key={i} className={cn("flex items-start gap-3 leading-6", message.length ? "py-4" : "py-2")}>
              {settled ? sent?.length ? (
                <span role="img" aria-label={APPROVAL_COPY[locale][sent.includes(i + 1) ? "approved" : "denied"]} className="mt-1 shrink-0">
                  {sent.includes(i + 1) ? <Check aria-hidden="true" className="size-4 text-success" strokeWidth={2.25} />
                    : <X aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={2.25} />}
                </span>
              ) : null : readOnly ? null : <input type="checkbox" checked={checked[i]} className="mt-1 size-4 shrink-0 accent-primary"
                onChange={e => setChecked(checked.map((old, index) => index === i ? e.target.checked : old))} />}
              <span className="min-w-0 wrap-anywhere">
                <span className={message.length ? "font-medium" : undefined}>{i + 1}. {head}</span>
                {message.length ? (
                  <span className="mt-1 flex flex-col gap-2 text-sm leading-6 text-muted-foreground">
                    {message.join("\n").split("\n\n").map((paragraph, at) => <span key={at} className="whitespace-pre-line">{paragraph}</span>)}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
      {settled ? (
        <div className="mt-3">
          <ApprovalStatus outcome={sent?.length ? "approved" : sent ? "declined" : "expired"}>
            {APPROVAL_COPY[locale][sent?.length ? "approved" : sent ? "denied" : "expired"]}{sent?.length ? ` (${sent.length}/${card.rows.length})` : null}
          </ApprovalStatus>
        </div>
      ) : readOnly ? null : <div className="mt-3 flex gap-2">
        <button type="button" disabled={!selected.length} className={cn(BASE_BUTTON, ACTIVE_TONE.primary, "disabled:opacity-50")}
          onClick={() => submit(false)}>{copy.send} ({selected.length})</button>
        <button type="button" className={cn(BASE_BUTTON, ACTIVE_TONE.default)} onClick={() => submit(true)}>{copy.deny}</button>
      </div>}
    </fieldset>
  );
}
