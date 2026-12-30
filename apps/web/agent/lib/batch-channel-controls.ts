import { isLocale, type Locale } from "../../lib/locale";
import { batchCopy, batchRows, fileBatchTitle, selectedIndices } from "@waka/protocol/batch-selection";
import type { shownPart } from "@waka/protocol/shown-part";

type Block = Record<string, unknown>;
const prefix = "waka_batch:";
const picker = "waka_batch_pick";

// The full rows stay in the prompt when a checkbox or toggle label is too short.
function optionText(prefix: string, row: string, files: boolean, limit: number) {
  if (!files) return (prefix + row.split(" — ")[0]).slice(0, limit);
  const text = prefix + row;
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

export function slackBatchControls(blocks: readonly Block[], prompt: string, id: string, locale: Locale) {
  const card = batchRows(prompt);
  if (!card) return blocks;
  const copy = batchCopy(card.heading, locale);
  const files = !!fileBatchTitle(card.heading);
  const options = card.rows.map((row, i) => ({
    text: { type: "plain_text", text: optionText((i + 1) + ". ", row, files, 75) }, value: String(i + 1),
  }));
  // The checkboxes already name every file in full, so the same list above them is left out.
  const listed = files && options.every(({ text }, i) => text.text.endsWith(". " + card.rows[i]));
  const withoutRows = (text: string) => text.split("\n").filter(line => !/^[-*•] /.test(line)).join("\n");
  const groups: Block[] = [];
  for (let start = 0; start < options.length; start += 10) {
    const group = options.slice(start, start + 10);
    groups.push({ type: "actions", block_id: prefix + id + ":" + start, elements: [
      { type: "checkboxes", action_id: picker, options: group, initial_options: group },
    ] });
  }
  return blocks.map(block => {
    if (block.type !== "container" || !Array.isArray(block.child_blocks)) return block;
    const children: Block[] = block.child_blocks.flatMap((child: Block) => {
      if (listed && child.type === "section" && child.text) {
        const { text, ...rest } = child.text as { text: string };
        const kept = withoutRows(text);
        return kept ? [{ ...child, text: { ...rest, text: kept } }] : [];
      }
      if (child.type !== "actions" || !Array.isArray(child.elements)) return [child];
      return [...groups, { ...child, elements: child.elements.map((button: Block) => ({
        ...button, text: { type: "plain_text", text: button.value === "approve" ? copy.send : copy.deny },
      })) }];
    });
    return { ...block, child_blocks: children };
  });
}

/** Read Slack's signed, complete form state on the final button click. Missing groups fail closed. */
export function slackBatchSelection(payload: {
  actions?: { action_id?: string }[];
  state?: { values?: Record<string, Record<string, { selected_options?: { value: string }[] }>> };
  message?: { blocks?: readonly Block[] };
}) {
  const action = payload.actions?.[0]?.action_id;
  if (!action?.startsWith("eve_input:")) return null;
  const interaction = /:tool-approval:([^:]+):button:\d+$/.exec(action)?.[1];
  if (!interaction) return null;
  const groups = (payload.message?.blocks ?? []).flatMap(block =>
    (Array.isArray(block.child_blocks) ? block.child_blocks as Block[] : [block])
      .map(child => child.block_id).filter((id): id is string =>
        typeof id === "string" && id.startsWith(prefix + interaction + ":")));
  if (!groups.length) return null;
  const values: string[] = [];
  for (const group of groups) {
    const selected = payload.state?.values?.[group]?.[picker]?.selected_options;
    if (!Array.isArray(selected)) return null;
    values.push(...selected.map(x => x.value));
  }
  return { batchInteraction: interaction, batchSelection: values.join(",") || "NONE" };
}

export function telegramBatchControls(prompt: string, id: string, locale: Locale, selected: readonly number[]) {
  const card = batchRows(prompt);
  if (!card) return null;
  const mask = selected.reduce((value, n) => value | (1 << (n - 1)), 0).toString(36);
  const data = (op: string) => "eve:b:" + id + ":" + mask + ":" + op;
  const files = !!fileBatchTitle(card.heading);
  const rows = card.rows.map((row, i) => [{
    text: optionText((selected.includes(i + 1) ? "✓ " : "✗ ") + (i + 1) + ". ", row, files, 64),
    callback_data: data(String(i + 1)),
  }]);
  const copy = batchCopy(card.heading, locale);
  rows.push([...(selected.length ? [{ text: copy.send + " (" + selected.length + ")", callback_data: data("send") }] : []),
    { text: copy.deny, callback_data: data("deny") }]);
  return { text: prompt, reply_markup: { inline_keyboard: rows } };
}

export function telegramBatchClick(value: unknown) {
  if (typeof value !== "string") return null;
  const match = /^eve:b:([\w-]+):([0-9a-z]{1,4}):(send|deny|[1-9]\d?)$/.exec(value);
  if (!match || value.length > 64) return null;
  const mask = parseInt(match[2]!, 36);
  if (mask >= 1 << 20) return null;
  const selected = selectedIndices("ALL", 20)!.filter(i => mask & (1 << (i - 1)));
  return { interactionId: match[1]!, op: match[3]!, selected };
}

/** Eve requires its original controls verbatim. Normalize the extra button only after Slack signature verification. */
export function slackBudgetSelection(action?: { action_id?: string; value?: string }) {
  const match = /^waka_budget:([1-9]\d*):(eve_input:.*?tool-approval:([^:]+):button:\d+)$/.exec(action?.action_id ?? "");
  if (!match || action?.value !== "approve") return null;
  return { actionId: match[2]!, attributes: { budgetInteraction: match[3]!, budgetMicros: match[1]! } };
}

export function telegramBudgetSelection(data: unknown) {
  const match = typeof data === "string" && data.length <= 64 && /^eve:a:([\w-]+):([1-9]\d*)$/.exec(data);
  return match ? { budgetInteraction: match[1]!, budgetMicros: match[2]! } : null;
}

export function whatsappBudgetSelection(actionId: string, value?: string) {
  const match = /^eve_input:([\w-]+):budget-([1-9]\d*)$/.exec(actionId);
  return match && value === "approve" ? { budgetInteraction: match[1]!, budgetMicros: match[2]! } : null;
}

export function slackAlwaysSelection(action?: { action_id?: string; value?: string }) {
  const match = /^waka_always:(eve_input:.*?tool-approval:([^:]+):button:\d+)$/.exec(action?.action_id ?? "");
  return match && action?.value === "approve" ? { actionId: match[1]!, attributes: { alwaysApprove: match[2]! } } : null;
}

/** Add "View all" after the answers. Its ID carries Eve's own, so a press finds the same request, also from a direct message. */
export function withSlackViewAll(blocks: readonly Block[], part: NonNullable<ReturnType<typeof shownPart>>) {
  function add(elements: Block[]) {
    const answer = elements.findLast(element => String(element.action_id).startsWith("eve_input:"));
    return answer ? [...elements, {
      type: "button", text: { type: "plain_text", text: part.label }, action_id: "waka_view:" + answer.action_id, value: part.locale,
    }] : elements;
  }
  return blocks.map(block => {
    if (block.type === "card" && Array.isArray(block.actions)) return { ...block, actions: add(block.actions) };
    if (block.type !== "container" || !Array.isArray(block.child_blocks)) return block;
    return { ...block, child_blocks: block.child_blocks.map((child: Block) =>
      child.type === "actions" && Array.isArray(child.elements) ? { ...child, elements: add(child.elements) } : child) };
  });
}

export function slackViewSelection(action: { actionId: string; value?: string }) {
  const actionId = /^waka_view:(eve_input:.+)$/.exec(action.actionId)?.[1];
  return actionId ? { actionId, locale: isLocale(action.value) ? action.value : "en" as const } : null;
}

export function telegramAlwaysSelection(data: unknown) {
  const match = typeof data === "string" && data.length <= 64 && /^eve:t:([\w-]+)$/.exec(data);
  return match ? { alwaysApprove: match[1]! } : null;
}

export function whatsappAlwaysSelection(actionId: string, value?: string) {
  const match = /^eve_input:([\w-]+):always$/.exec(actionId);
  return match && value === "approve" ? { alwaysApprove: match[1]! } : null;
}
