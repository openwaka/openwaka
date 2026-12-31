import { chunkPlainText, slackPreviewMrkdwn } from "./slack-markdown";
import { approvedAlways, REVIEWED_CHANGES } from "../../lib/connector-approval-target";
import { alwaysApproved, offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import { offeredBudget } from "../../lib/aisa-choices";
import { rowCells, shownPart } from "@waka/protocol/shown-part";
import { slackBatchControls, withSlackViewAll } from "./batch-channel-controls";
import { splitDetails } from "@waka/protocol/approval-details";
import { batchRows, whatsappBatchText } from "@waka/protocol/batch-selection";
import {
  APPROVAL_COPY,
  approvalWaitingStatus,
  inferApprovalLocale,
  numberedApprovalText,
  localizeApprovalOptionLabel,
  localizeApprovalOutcome,
} from "@waka/protocol/approval-copy";
import type { Locale } from "../../lib/locale";
import { splitScript } from "@waka/protocol/script-approval";

import { memberLocale as chatLocale } from "./chat-link-copy";
import { memberLocale } from "./connector-sign-in";
import { showDetails } from "./approval-details";
import { underlyingName } from "../integrations/routing";
import { rejectedApproval } from "./product-events";
import { hasConsentSection } from "./scheduled-consent-copy";
import { sameInteractiveRequester, type MemberAuth } from "./tool-support";

/** Eve supplies a fixed English budget prompt, so use the configured reply language for these cards. */
export async function interactionLocale(
  request: { kind?: string; prompt?: string } | undefined,
  attrs?: Readonly<Record<string, unknown>>,
): Promise<Locale> {
  const userId = typeof attrs?.userId === "string" ? attrs.userId : undefined;
  if (request?.kind === "budget" && typeof attrs?.orgId === "string") {
    return await chatLocale({ organizationId: attrs.orgId, userId }) ?? "en";
  }
  const fallback = userId ? await memberLocale(userId) : "en";
  return request?.kind === "approval" ? inferApprovalLocale(request.prompt, fallback) : fallback;
}

export function sameMemberResponder({ request, response }: {
  request: { principal?: MemberAuth["current"] };
  response: { principal: MemberAuth["current"] };
}) {
  if (sameInteractiveRequester(request.principal, response.principal)) {
    return { status: "allowed" as const };
  }
  rejectedApproval(response.principal, "wrong_requester");
  return { status: "rejected" as const, reason: "Only the person who requested this action can answer." };
}

// Eve exposes the decision but omits custom responder attributes.
// Read the committed selection before execution consumes the same pin.
// Adapter handlers get Eve's internal view, which the `eve/events` readers refuse, so the call comes from the opened event.
export async function settledAlwaysApprove(ctx: {
  session?: { id?: string; auth?: { current?: { attributes: Readonly<Record<string, unknown>> } | null } };
}, approval: Pick<PendingApprovalRecord, "callId">, outcome: string | undefined) {
  const { orgId, userId } = ctx.session?.auth?.current?.attributes ?? {};
  if (outcome !== "accepted" || !approval.callId || !ctx.session?.id ||
      typeof orgId !== "string" || typeof userId !== "string") return false;
  return approvedAlways(orgId, userId, ctx.session.id, approval.callId).catch(() => false);
}

export type PendingApprovalRecord = {
  superseded?: boolean;
  alwaysApproved?: boolean;
  kind?: "approval" | "budget";
  interactionId: string;
  /** The tool call the approval is for. */
  callId?: string;
  locale: Locale;
  options?: ApprovalOption[];
  prompt: string;
  /** What has to reach the chat before the card, when it does not fit there. */
  details?: string[];
  /** When the chat app took the card that follows the details. Nothing sent before that answers it. */
  shownAt?: number;
  messageId?: string;
  /** Slack user ID of the member who can answer. */
  requester?: string;
};

export type ApprovalUxState = {
  wakaPendingApprovals?: Record<string, PendingApprovalRecord>;
  wakaOpenOtherPrompts?: string[];
  wakaPromptOrder?: string[];
};

export type ApprovalOption = {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly style?: "primary" | "danger" | "default";
};

export type TypedApprovalResolution =
  | { kind: "passthrough" }
  | { kind: "answer"; answer: { interactionId: string; optionId: string }; locale: Locale }
  | { kind: "ambiguous"; locale: Locale; hint: string };

const TELEGRAM_HITL_CALLBACK_PREFIX = "eve:";
const TELEGRAM_PROMPT_MAX_LENGTH = 4000;

export function trackOpenedInteraction(
  state: ApprovalUxState,
  input: {
    interactionId: string;
    kind?: string;
    prompt?: string;
    options?: readonly ApprovalOption[];
    messageId?: string;
    requester?: string;
    subject?: object;
    shownAt?: number;
  },
  locale: Locale,
) {
  if (input.kind === "sign-in") return;
  const order = state.wakaPromptOrder ?? [];
  if (!order.includes(input.interactionId)) {
    state.wakaPromptOrder = [...order, input.interactionId];
  }
  if (input.kind === "approval" || input.kind === "budget") {
    const { card, details } = splitDetails(input.prompt ?? "");
    state.wakaPendingApprovals = {
      ...state.wakaPendingApprovals,
      [input.interactionId]: {
        interactionId: input.interactionId,
        kind: input.kind,
        locale,
        options: (input.options ?? []).map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
          ...(option.style ? { style: option.style } : {}),
        })),
        prompt: input.kind === "budget" ? APPROVAL_COPY[locale].usageLimitPrompt : card,
        ...(details.length ? { details, ...(input.shownAt && { shownAt: input.shownAt }) } : {}),
        ...(input.subject && "callId" in input.subject ? { callId: String(input.subject.callId) } : {}),
        ...(input.messageId ? { messageId: input.messageId } : {}),
        ...(input.requester ? { requester: input.requester } : {}),
      },
    };
    return;
  }
  const existing = state.wakaOpenOtherPrompts ?? [];
  if (!existing.includes(input.interactionId)) {
    state.wakaOpenOtherPrompts = [...existing, input.interactionId];
  }
}

export function trackSettledInteraction(state: ApprovalUxState, interactionId: string): PendingApprovalRecord | undefined {
  const existing = state.wakaPendingApprovals?.[interactionId];
  if (existing && state.wakaPendingApprovals) {
    const rest = Object.fromEntries(
      Object.entries(state.wakaPendingApprovals).filter(([id]) => id !== interactionId),
    );
    state.wakaPendingApprovals = Object.keys(rest).length ? rest : undefined;
  }
  if (state.wakaOpenOtherPrompts?.length) {
    const next = state.wakaOpenOtherPrompts.filter((id) => id !== interactionId);
    state.wakaOpenOtherPrompts = next.length ? next : undefined;
  }
  if (state.wakaPromptOrder?.length) {
    const nextOrder = state.wakaPromptOrder.filter((id) => id !== interactionId);
    state.wakaPromptOrder = nextOrder.length ? nextOrder : undefined;
  }
  return existing;
}

export function clearTrackedInteractions(state: ApprovalUxState) {
  state.wakaPendingApprovals = undefined;
  state.wakaOpenOtherPrompts = undefined;
  state.wakaPromptOrder = undefined;
}

/** Extract plain text from a message only when it contains no file/image attachments. */
export function extractPlainMessageText(message: unknown): string | null {
  if (typeof message === "string") return message;
  if (!Array.isArray(message) || message.length === 0) return null;
  const texts: string[] = [];
  for (const part of message) {
    if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "text") return null;
    const text = (part as { text?: unknown }).text;
    if (typeof text !== "string") return null;
    texts.push(text);
  }
  return texts.join("\n");
}

const slackUserMention = /<@([A-Z0-9]+)(?:\|[^>]*)?>/gu;

/** Strip Slack bot mentions (`<@U12345>` / `<@U12345|waka>`) before checking for standalone typed approvals. */
export function stripSlackBotMention(text: string, botUserId: string): string {
  return text.replace(slackUserMention, (tag, id) => id === botUserId ? "" : tag).trim();
}

/** After the verified bot mention is removed, a decision addressed to someone else leaves the card open. */
export function isRedirectedSlackDecision(text: string): boolean {
  return /^\s*<(?:@|!)[^>]+>/u.test(text);
}

/** Never pass a native option, number or a message to someone else to Eve as an unmentioned answer. */
export function shouldKeepSlackInteractionOpen(text: string | null | undefined, botUserId?: string): boolean {
  if (!text) return false;
  for (const [, id] of text.matchAll(slackUserMention)) {
    if (id !== botUserId) return true;
  }
  const reply = text.trim().toLowerCase();
  return /<!(?:here|channel|everyone|subteam\^[^>]+)>/iu.test(text) || /^\d+$/.test(reply) ||
    Object.values(APPROVAL_COPY).some(copy => [copy.approve, copy.deny, copy.stop].some(label => label.toLowerCase() === reply));
}

/** Only exact options bypass steering. The web channel shows just the first pending prompt. */
export function resolveTypedApprovalInput(
  state: ApprovalUxState,
  rawText: string | null | undefined,
  options?: { multiApproval?: "ambiguous" | "head" },
): TypedApprovalResolution {
  if (!rawText) return { kind: "passthrough" };
  const pendingMap = state.wakaPendingApprovals ?? {};
  const pending = Object.values(pendingMap);
  const headId = options?.multiApproval === "head" && state.wakaPromptOrder?.[0];
  const target = headId ? pendingMap[headId] : pending[0];
  if (!target || (!headId && state.wakaOpenOtherPrompts?.length)) return { kind: "passthrough" };

  const text = rawText.trim().toLowerCase();
  const choice = target.options?.find((option, index) => text === String(index + 1) || text === option.id.toLowerCase() ||
    text === localizeApprovalOptionLabel(option, target.locale, target.kind).toLowerCase());
  if (!choice || batchRows(target.prompt)) return { kind: "passthrough" };
  if (options?.multiApproval !== "head" && pending.length > 1) {
    const locale = pending[pending.length - 1]!.locale;
    return { kind: "ambiguous", locale, hint: APPROVAL_COPY[locale].multiplePendingHint };
  }

  return {
    kind: "answer",
    answer: { interactionId: target.interactionId, optionId: choice.id },
    locale: target.locale,
  };
}

/** Whether a card takes this text as an answer, here or in Eve's own resolver: a number, an option by name, or items of a batch. */
export function answersCard({ prompt, options = [], locale, kind }: PendingApprovalRecord, text: string) {
  const reply = text.trim().toLowerCase(), number = Number(reply), batch = batchRows(prompt);
  const last = batch ? Infinity : options.length + (offeredAlwaysApprove(prompt) || offeredBudget(prompt) ? 1 : 0);
  return (reply !== "" && Number.isInteger(number) && number > 0 && number <= last) || (!!batch && /^(?:[\d,，\s]+|all|none)$/.test(reply)) ||
    options.some(option => [option.id, option.label, localizeApprovalOptionLabel(option, locale, kind)].some(name => name.toLowerCase() === reply));
}

function truncateText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export type TelegramHitlState = ApprovalUxState & {
  hitlCallbacks?: Record<string, { interactionId: string; optionId: string }>;
  hitlPrompts?: Record<string, { messageId: string; text: string; options: { id: string; label: string }[] }>;
  nextHitlCallbackId?: number;
};

/**
 * Render a localized Telegram approval card and register Eve-compatible `eve:<id>` callback keys in channel state.
 */
export function buildLocalizedTelegramApproval(
  state: TelegramHitlState,
  interactionId: string,
  request: { kind?: string; prompt: string; options?: readonly ApprovalOption[] },
  locale: Locale,
) {
  const options = (request.options ?? []).map((option) => ({
    id: option.id,
    label: localizeApprovalOptionLabel(option, locale, request.kind),
  }));
  const buttons: { text: string; callback_data: string }[] = [];
  const nextCallbacks = { ...state.hitlCallbacks };
  let counter = state.nextHitlCallbackId ?? 0;

  for (const option of options) {
    const key = interactionId.startsWith("run-") ? `${interactionId}:${option.id}`
      : `${TELEGRAM_HITL_CALLBACK_PREFIX}${counter.toString(36)}`;
    counter += 1;
    nextCallbacks[key] = { interactionId, optionId: option.id };
    buttons.push({ text: truncateText(option.label, 64), callback_data: key });
  }

  const always = offeredAlwaysApprove(request.prompt);
  if (always) buttons.splice(1, 0, { text: always.label, callback_data: `eve:t:${interactionId}` });
  const offer = offeredBudget(request.prompt);
  if (offer) buttons.splice(1, 0, { text: offer.label, callback_data: `eve:a:${interactionId}:${offer.micros}` });
  state.hitlCallbacks = nextCallbacks;
  state.nextHitlCallbackId = counter;

  const rows: { text: string; callback_data: string }[][] = [];
  const width = offer || always ? 1 : 2;
  for (let i = 0; i < buttons.length; i += width) {
    rows.push(buttons.slice(i, i + width));
  }

  return {
    text: request.kind === "budget" ? APPROVAL_COPY[locale].usageLimitPrompt : truncateText(request.prompt, TELEGRAM_PROMPT_MAX_LENGTH),
    options,
    reply_markup: { inline_keyboard: rows },
  };
}

export function formatTelegramSettledApproval(
  promptText: string,
  outcome: string | undefined,
  locale: Locale,
  answeredBy?: string,
  kind?: string,
  always = false,
): string {
  const label = truncateText(always && outcome === "accepted" ? alwaysApproved(locale) : localizeApprovalOutcome(outcome, locale, answeredBy, kind), 90);
  return `${promptText}\n\n${label}`;
}

type SlackBlock = Record<string, unknown>;
type SlackCardMessageLike = {
  readonly blocks: readonly SlackBlock[];
  readonly text: string;
};
type SlackInteractionCardPartsLike = {
  readonly controls: SlackCardMessageLike;
  readonly details?: SlackCardMessageLike;
};

function localizeSlackOpenBlock(node: unknown, locale: Locale, kind?: string, requester?: string): unknown {
  if (Array.isArray(node)) return node.map((item) => localizeSlackOpenBlock(item, locale, kind, requester));
  if (!node || typeof node !== "object") return node;

  const record = node as Record<string, unknown>;
  const copy = APPROVAL_COPY[locale];
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = localizeSlackOpenBlock(value, locale, kind, requester);
  }

  // Eve renders options with descriptions as radio buttons. Keep the action IDs and values
  // intact for its validator, and omit the redundant English descriptions.
  if (kind === "budget") {
    if (out.type === "section") out.text = { type: "plain_text", text: copy.usageLimitPrompt };
    if (out.type === "card") out.body = { type: "mrkdwn", text: copy.usageLimitPrompt };
    if (out.type === "container") out.title = { type: "plain_text", text: copy.usageLimitPrompt };
    if (typeof out.value === "string") delete out.description;
  }
  if ((out.type === "button" || kind === "budget") && typeof out.value === "string" && out.text && typeof out.text === "object") {
    const textObj = out.text as Record<string, unknown>;
    if (typeof textObj.text === "string") {
      const label = localizeApprovalOptionLabel({ id: out.value, label: textObj.text }, locale, kind);
      out.text = { ...textObj, text: label };
    }
  }

  // Eve's paused subtext / container subtitle says anyone can answer. Name the requester instead.
  const waitingStatus = approvalWaitingStatus(locale, requester && `<@${requester}>`);
  for (const field of ["subtext", "subtitle"] as const) {
    const sub = out[field];
    if (sub && typeof sub === "object" && typeof (sub as Record<string, unknown>).text === "string") {
      const current = (sub as Record<string, unknown>).text as string;
      if (current.includes("I've paused until someone approves or denies.")) {
        out[field] = {
          ...(sub as Record<string, unknown>),
          text: current.replace("I've paused until someone approves or denies.", waitingStatus),
        };
      } else if (current.includes("Waiting for your approval")) {
        out[field] = {
          ...(sub as Record<string, unknown>),
          text: current.replace("Waiting for your approval", waitingStatus),
        };
      }
    }
  }

  return out;
}

// Preserve only plain single-user (<@U...>/<@W...>) and single-channel (<#C...>/<#G...>) Slack tags
// (no pipe label spoofing, no <!channel>/<!here>/<!everyone>/<!subteam...>, no <url|text> links).
const SAFE_SLACK_ENTITY_TAG_RE = /<(?:@[UW][A-Z0-9]{6,14}|#[CG][A-Z0-9]{6,14})>/g;

export function escapeSlackTextChunk(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeSlackMrkdwn(value: string): string {
  let out = "";
  let lastIndex = 0;
  for (const match of value.matchAll(SAFE_SLACK_ENTITY_TAG_RE)) {
    const index = match.index!;
    out += escapeSlackTextChunk(value.slice(lastIndex, index)) + match[0];
    lastIndex = index + match[0].length;
  }
  return out + escapeSlackTextChunk(value.slice(lastIndex));
}

const SLACK_CHANNEL_TAG_RE = /<#[CG][A-Z0-9]{6,14}>/;

function slackDmPreview(lines: string[], headerLines: number) {
  // Only the first line can name a private channel, by its tag. Slack shows the name to those who may see it.
  const header = escapeSlackTextChunk(lines.slice(0, headerLines).join("\n")).replace(/^(.*?)&lt;(#[CG][A-Z0-9]{6,14})&gt;/, "$1<$2>");
  const body = slackPreviewMrkdwn(lines.slice(headerLines).join("\n"));
  return [header, body].filter(Boolean).join("\n");
}

function truncateSlackMrkdwn(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max - 1).replace(/(?:<[@#]?[^>\s]*|&[a-z#0-9]*)$/i, "");
  return `${cut}…`;
}

function effectiveSlackOutcome(
  outcome: string | undefined,
  answer: unknown,
): string | undefined {
  if (outcome !== undefined) return outcome;
  const optionId = answer && typeof answer === "object" ? (answer as { optionId?: unknown }).optionId : undefined;
  if (optionId === "approve") return "accepted";
  if (optionId === "deny" || optionId === "cancel" || optionId === "stop") return "declined";
  return undefined;
}

function localizeSlackSettledControls(
  prompt: string,
  outcome: string | undefined,
  locale: Locale,
  answeredBy?: string,
  dm = false,
  kind?: string,
  always = false,
): SlackCardMessageLike {
  const mention = answeredBy ? `<@${answeredBy}>` : undefined;
  const label = always && outcome === "accepted" ? alwaysApproved(locale, mention) : localizeApprovalOutcome(outcome, locale, mention, kind);
  const icon = outcome === "accepted" ? ":white_check_mark:" : outcome === "declined" ? ":no_entry_sign:" : ":information_source:";
  const summaryLine = `${icon} *${label}*`;
  const details = dm ? slackDmPreview(prompt.split("\n"), 2) : escapeSlackMrkdwn(prompt);
  const text = `${truncateSlackMrkdwn(details, 2900)}\n${summaryLine}`;
  return {
    blocks: [{ type: "section", text: { type: "mrkdwn", text, ...(dm && { verbatim: true }) } }],
    text: label,
  };
}

const SLACK_TABLE_COLUMNS = 20;

/** Review details as plain text. The rows above a "First 3 of 120 rows" line become a table when Slack can show one. */
function slackReviewBlocks(lines: string[]): SlackBlock[] {
  const text = (part: string[]) => chunkPlainText(part.join("\n")).map((chunk) => ({ type: "section", text: { type: "plain_text", text: chunk } }));
  const prompt = lines.join("\n");
  const end = lines.length - (offeredAlwaysApprove(prompt) ? 2 : 1);
  let start = end;
  while (start > 0 && rowCells(lines[start - 1]!)) start -= 1;
  const rows = lines.slice(start, end).map((line) => rowCells(line)!);
  const columns = Math.max(0, ...rows.map((row) => row.length));
  if (!shownPart(prompt)?.rows || !columns || columns > SLACK_TABLE_COLUMNS) return text(lines);
  return [...text(lines.slice(0, start)), {
    type: "table",
    column_settings: Array.from({ length: columns }, () => ({ is_wrapped: true })),
    rows: rows.map((row) => Array.from({ length: columns }, (_, i) => ({ type: "raw_text", text: row[i] ?? "—" }))),
  }, ...text(lines.slice(end))];
}

function localizeSlackOpenBlocks(blocks: readonly SlackBlock[], prompt: string, locale: Locale, structured: boolean, dm: boolean, single: boolean, requester?: string): readonly SlackBlock[] {
  const localized = localizeSlackOpenBlock(blocks, locale, undefined, requester) as SlackBlock[];
  const offer = dm ? undefined : offeredBudget(prompt);
  const always = single && offeredAlwaysApprove(prompt);
  const script = dm ? null : splitScript(prompt);
  const rawLines = dm
    ? prompt.split("\n")
    : (script?.text ?? prompt).split(/\r?\n/).map((line) => line.trimEnd());
  if (!dm) {
    while (rawLines.length && !rawLines[0]!.trim()) rawLines.shift();
    while (rawLines.length && !rawLines.at(-1)!.trim()) rawLines.pop();
  }
  const lines = dm ? rawLines : rawLines.filter((line, i, all) => line.trim() || (i > 0 && all[i - 1]!.trim()));
  if (lines.filter((line) => line.trim()).length < 2 && !structured) return localized;

  const heading = dm ? lines[0] : lines[0]?.trim();
  const detailLines = lines.slice(1);
  if (!dm) while (detailLines.length && !detailLines[0]!.trim()) detailLines.shift();
  const allLines = heading !== undefined ? [heading, ...detailLines] : detailLines;
  // Keep long recipient lists visible below Slack's short container title. The title is plain text and cannot show a channel tag.
  const shortHeading = (heading?.length ?? 0) <= 140 && !(dm && SLACK_CHANNEL_TAG_RE.test(heading ?? ""));
  const title = shortHeading ? heading : { en: "Review this request", zh: "请核对这项操作", "pt-BR": "Confira esta solicitação", de: "Anfrage prüfen" }[locale];
  const details = (shortHeading ? detailLines : allLines).join("\n");
  const detailBlocks: SlackBlock[] = !details ? [] : dm
    ? [{ type: "section", text: { type: "mrkdwn", verbatim: true, text: truncateSlackMrkdwn(slackDmPreview(shortHeading ? detailLines : allLines, shortHeading ? 1 : 2), 2900) } }]
    : structured
      ? slackReviewBlocks(shortHeading ? detailLines : allLines)
      : [{ type: "section", text: { type: "mrkdwn", text: truncateSlackMrkdwn(escapeSlackMrkdwn(details), 2900) } }];
  if (script) detailBlocks.push(...chunkPlainText(script.source).map((text) => ({
    type: "rich_text", elements: [{ type: "rich_text_preformatted", elements: [{ type: "text", text }] }],
  })));
  function buttons(elements: SlackBlock[]) {
    if (always) return elements.flatMap(button => button.value === "approve" ? [button, {
      type: "button", text: { type: "plain_text", text: always.label },
      action_id: "waka_always:" + button.action_id, value: "approve",
    }] : [button]);
    if (!offer) return elements;
    return elements.flatMap(button => button.value === "approve" ? [button, {
      type: "button", text: { type: "plain_text", text: offer.label },
      action_id: `waka_budget:${offer.micros}:${button.action_id}`, value: "approve",
    }] : [button]);
  }
  return localized.map((block) => {
    if (block.type === "card" && Array.isArray(block.actions)) return { ...block, actions: buttons(block.actions) };
    if (block.type !== "container" || !Array.isArray(block.child_blocks)) return block;
    const childBlocks = (block.child_blocks as SlackBlock[]).flatMap((child) => {
      if (child.type === "actions" && Array.isArray(child.elements)) return [{ ...child, elements: buttons(child.elements) }];
      if (child.type !== "rich_text") return [child];
      return detailBlocks;
    });
    return {
      ...block,
      title: { type: "plain_text", text: title },
      child_blocks: childBlocks,
    };
  });
}

/**
 * Localize a Slack approval card produced by Eve's default renderer while keeping Eve's `action_id` and `value` intact.
 */
export function localizeSlackApprovalCard(
  card: {
    readonly answeredBy?: string;
    readonly superseded?: boolean;
    readonly alwaysApproved?: boolean;
    readonly requester?: string;
    readonly interaction: {
      readonly interactionId?: string;
      readonly status: string;
      readonly call?: { readonly name: string; readonly input?: unknown };
      readonly outcome?: string;
      readonly answer?: unknown;
      readonly request: { readonly kind: string; readonly prompt: string };
    };
  },
  parts: SlackInteractionCardPartsLike,
  fallbackLocale: Locale = "en",
): SlackInteractionCardPartsLike {
  const { kind, prompt } = card.interaction.request;
  if (kind !== "approval" && kind !== "budget") return parts;
  const locale = kind === "budget" ? fallbackLocale : inferApprovalLocale(prompt, fallbackLocale);
  // Eve's Slack container otherwise puts the full prompt in its short title and shows raw arguments below it.
  const call = card.interaction.call;
  const name = call?.name === "tasks" ? underlyingName(call) : call?.name;
  const tool = name === "integration_execute" ? (batchRows(prompt) ? "connector_execute_batch" : "connector_execute_action") : name;
  const dm = tool === "send_slack_dm" || tool === "post_to_slack_channel";
  const channelChange = ["create_slack_channel", "invite_to_slack_channel", "join_slack_channel",
    "set_slack_channel_topic", "remove_from_slack_channel", "archive_slack_channel", "leave_slack_channel"].includes(tool ?? "");
  const scheduledTask = tool === "schedule_task" || tool === "update_scheduled_task" || tool === "cancel_scheduled_task";
  // A task card that approves actions shows them in full, as plain text.
  const structured = tool === "integration_connect" || dm || channelChange || tool === "connector_execute_action" || tool === "connector_execute_batch" || tool === "aisa_run" || tool === "aisa_set_budget" || tool === "delete_doc" || tool === "update_workspace_instructions" || tool === "connector_update_tool_permissions" || (Object.hasOwn(REVIEWED_CHANGES, tool ?? "") && !scheduledTask) || hasConsentSection(prompt) || splitScript(prompt) !== null;
  const open = card.interaction.status === "open" && card.interaction.answer === undefined;
  // A prompt with details explains the call in full. Only a one-line prompt still needs Eve's raw arguments.
  if (!card.superseded && kind === "approval" && locale === "en" && !structured && !scheduledTask && !prompt.trim().includes("\n")) {
    return open ? { ...parts, controls: { ...parts.controls,
      blocks: localizeSlackOpenBlock(parts.controls.blocks, locale, kind, card.requester) as SlackBlock[] } } : parts;
  }

  if (open) {
    if (kind === "budget") {
      return { controls: {
        text: APPROVAL_COPY[locale].usageLimitPrompt,
        blocks: localizeSlackOpenBlock(parts.controls.blocks, locale, kind) as SlackBlock[],
      } };
    }
    const blocks = localizeSlackOpenBlocks(parts.controls.blocks, prompt, locale, structured, dm, tool === "connector_execute_action", card.requester);
    const controls = tool === "connector_execute_batch" && card.interaction.interactionId
      ? slackBatchControls(blocks, prompt, card.interaction.interactionId, locale) : blocks;
    const part = (tool === "connector_execute_action" || tool === "connector_execute_batch" || tool === "post_to_slack_channel") && shownPart(prompt);
    return { ...parts, controls: { ...parts.controls, blocks: part ? withSlackViewAll(controls, part) : controls } };
  }

  return {
    ...parts,
    controls: localizeSlackSettledControls(
      kind === "budget" ? APPROVAL_COPY[locale].usageLimitPrompt : prompt,
      card.superseded ? "superseded-by-message" : effectiveSlackOutcome(card.interaction.outcome, card.interaction.answer),
      locale,
      card.answeredBy,
      dm,
      kind,
      card.alwaysApproved,
    ),
  };
}

function encodeChatSdkInputAction(prefix: string, interactionId: string, optionId: string): string {
  return `${prefix}${encodeURIComponent(interactionId)}:${encodeURIComponent(optionId)}`;
}

/** Extract the Eve interaction ID from a Chat SDK prompt card built with `actionPrefix` button IDs. */
export function extractChatSdkCardInteractionId(payload: unknown, actionPrefix: string): string | null {
  if (!payload || typeof payload !== "object") return null;
  const card = (payload as { card?: unknown }).card;
  if (!card || typeof card !== "object") return null;
  const children = (card as { children?: unknown }).children;
  if (!Array.isArray(children)) return null;
  for (const child of children) {
    if (!child || typeof child !== "object" || (child as { type?: unknown }).type !== "actions") continue;
    const buttons = (child as { children?: unknown }).children;
    if (!Array.isArray(buttons)) continue;
    for (const button of buttons) {
      const id = button && typeof button === "object" ? (button as { id?: unknown }).id : undefined;
      if (typeof id !== "string" || !id.startsWith(actionPrefix)) continue;
      const rest = id.slice(actionPrefix.length);
      const colon = rest.indexOf(":");
      if (colon <= 0) continue;
      try {
        return decodeURIComponent(rest.slice(0, colon));
      } catch {
        return rest.slice(0, colon);
      }
    }
  }
  return null;
}

/**
 * Build a localized Chat SDK approval payload descriptor (used by WhatsApp) with Eve's exact `eve_input:` button IDs.
 */
export function buildLocalizedChatSdkApproval(
  interaction: {
    readonly interactionId: string;
    readonly request: { readonly kind?: string; readonly prompt: string; readonly options?: readonly ApprovalOption[] };
  },
  inputActionPrefix: string,
  locale: Locale,
) {
  const { kind } = interaction.request;
  const prompt = kind === "budget" ? APPROVAL_COPY[locale].usageLimitPrompt : interaction.request.prompt;
  const batch = batchRows(prompt);
  if (batch) {
    const prompt = whatsappBatchText(batch.heading, batch.rows, locale);
    return { prompt, fallbackText: prompt, buttons: [] };
  }
  const buttons = (interaction.request.options ?? []).map((option) => ({
    id: encodeChatSdkInputAction(inputActionPrefix, interaction.interactionId, option.id),
    label: localizeApprovalOptionLabel(option, locale, kind),
    style: option.style === "primary" || option.style === "danger" ? option.style : ("default" as const),
    value: option.id,
  }));
  const always = offeredAlwaysApprove(prompt);
  if (always) buttons.splice(1, 0, {
    id: encodeChatSdkInputAction(inputActionPrefix, interaction.interactionId, "always"),
    label: always.label, style: "default", value: "approve",
  });
  const offer = offeredBudget(prompt);
  if (offer) buttons.splice(1, 0, {
    id: encodeChatSdkInputAction(inputActionPrefix, interaction.interactionId, "budget-" + offer.micros),
    label: offer.shortLabel,
    style: "default", value: "approve",
  });
  const fallbackText = buttons.length > 0
    ? numberedApprovalText(prompt, buttons.map(button => button.label), locale)
    : prompt;

  return {
    prompt,
    buttons,
    fallbackText,
  };
}

/** The prompts Eve posted, by message, to edit each once it is answered. */
export type PromptCards = { pendingInputCards?: Record<string, { requests: unknown[]; resolved: Record<string, unknown> }> };

/**
 * Wrap Eve's compiled `chatSdkChannel` `committed` handler so Eve performs its own `snapshotOf` + prompt-queue
 * selection on raw projection tables, while outgoing approval cards tracked on `interaction.opened` are localized.
 */
export function wrapChatSdkCommitted<
  TThread extends { post: (...args: never[]) => Promise<unknown> },
  TCtx extends { state: ApprovalUxState & PromptCards; thread?: TThread | null; session?: Parameters<typeof showDetails>[0] },
>(
  defaultCommitted: (event: unknown, ctx: TCtx) => Promise<void>,
  actionPrefix: string,
  renderApprovalPayload: (localized: ReturnType<typeof buildLocalizedChatSdkApproval>, ctx: TCtx, pending: PendingApprovalRecord) => unknown,
  onPosted?: (ctx: TCtx, interactionId: string) => Promise<void> | void,
): (event: unknown, ctx: TCtx) => Promise<void> {
  return async (event: unknown, ctx: TCtx) => {
    const thread = ctx.thread;
    if (!thread) {
      await defaultCommitted(event, ctx);
      return;
    }
    let long: { messageId: string; prompt: string } | undefined;
    const localizedThread = new Proxy(thread, {
      get(target, prop) {
        if (prop === "post") {
          return async (payload: unknown, ...rest: unknown[]) => {
            const postFn = target.post as (message: unknown, ...args: unknown[]) => Promise<unknown>;
            const interactionId = extractChatSdkCardInteractionId(payload, actionPrefix);
            const pending = interactionId ? ctx.state.wakaPendingApprovals?.[interactionId] : undefined;
            if (pending) {
              const send = async (text: string) => (await postFn.call(target, text) as { id?: string } | undefined)?.id;
              // Without a message ID, Eve does not count the card as shown.
              if (pending.details && !await showDetails(ctx.session, pending, pending.details, send)) return { id: "" };
              const localized = buildLocalizedChatSdkApproval(
                { interactionId: pending.interactionId, request: { kind: pending.kind, prompt: pending.prompt, options: pending.options } },
                actionPrefix,
                pending.locale,
              );
              const posted = await postFn.call(target, await renderApprovalPayload(localized, ctx, pending), ...rest) as { id?: string } | undefined;
              if (pending.details && posted?.id) {
                pending.shownAt = Date.now();
                long = { messageId: posted.id, prompt: pending.prompt };
              }
              await onPosted?.(ctx, pending.interactionId);
              return posted;
            }
            return postFn.call(target, payload, ...rest);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await defaultCommitted(event, { ...ctx, thread: localizedThread });
    // Eve keeps its own request, whose prompt also has the messages that went out before the card.
    const cards = ctx.state.pendingInputCards, card = long && cards?.[long.messageId];
    if (long && card) {
      const { messageId, prompt } = long;
      const requests = (card.requests as { request: object }[]).map(asked => ({ ...asked, request: { ...asked.request, prompt } }));
      ctx.state.pendingInputCards = { ...cards, [messageId]: { ...card, requests } };
    }
  };
}
