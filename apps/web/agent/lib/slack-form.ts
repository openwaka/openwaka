import type { SlackViewSubmitEvent } from "eve/channels/slack";
import { z } from "zod";
import { escapeSlackMrkdwn } from "./approval-ux";
import { record } from "./tool-support";

export const SLACK_FORM = "waka_slack_form";

const short = (name: string, max: number) => z.string().trim().min(1, `Provide a non-empty ${name}.`)
  .max(max, `Shorten the ${name} to ${max} characters or fewer.`);
const field = z.strictObject({
  label: short("field label", 75),
  type: z.enum(["text", "long_text", "number", "date", "time", "select", "multi_select", "person"]),
  required: z.boolean(),
  placeholder: short("placeholder", 150).optional(),
  options: z.array(short("option", 75)).min(1).max(25, "Use at most 25 options per field.")
    .refine(items => new Set(items).size === items.length, "Use distinct options.").optional(),
}).refine(f => (f.type === "select" || f.type === "multi_select") === !!f.options,
  "Provide options for select and multi_select only. Each needs at least one option.");

export const slackFormInput = z.strictObject({
  message: short("message", 3000),
  title: short("title", 24),
  buttonLabel: short("button label", 75),
  submitLabel: short("submit label", 24),
  respondents: z.enum(["requester", "anyone"]),
  fields: z.array(field).min(1, "Add at least one field.").max(10, "Use at most 10 fields."),
});

const button = slackFormInput.extend({
  connectionId: z.string().min(1), channelId: z.string().regex(/^[DCG][A-Z0-9]+$/), threadTs: z.string().regex(/^\d+\.\d+$/),
  requester: z.string().min(1), memberId: z.string().min(1),
});
const metadata = button.extend({ messageTs: z.string().regex(/^\d+\.\d+$/) });
export type SlackForm = z.infer<typeof metadata>;

function readForm<T>(schema: z.ZodType<T>, value?: string) {
  if (!value) return;
  try { return schema.safeParse(JSON.parse(value)).data; } catch { return; }
}

const plain = (text: string) => ({ type: "plain_text", text });
export function formPost(form: z.infer<typeof button>) {
  const value = JSON.stringify(form);
  if (value.length > 2000) throw new Error("The Slack form is too large for a button. Use fewer or shorter fields or options.");
  return {
    text: form.message, mrkdwn: false,
    blocks: [
      { type: "section", text: plain(form.message) },
      { type: "actions", elements: [{ type: "button", action_id: SLACK_FORM, text: plain(form.buttonLabel), value }] },
    ],
  };
}

function element(f: z.infer<typeof field>) {
  switch (f.type) {
    case "text": case "long_text": return { type: "plain_text_input", multiline: f.type === "long_text" };
    case "number": return { type: "number_input", is_decimal_allowed: true };
    case "time": return { type: "timepicker" };
    case "date": return { type: "datepicker" };
    case "person": return { type: "users_select" };
    case "select": case "multi_select": return {
      type: f.type === "select" ? "static_select" : "multi_static_select",
      options: f.options!.map(value => ({ text: plain(value), value })),
    };
  }
}

export function formModal(value: string, messageTs: string) {
  const form = readForm(button, value);
  if (!form) return;
  const private_metadata = JSON.stringify({ ...form, messageTs });
  if (private_metadata.length > 3000) return;
  const view = {
    type: "modal", callback_id: SLACK_FORM, private_metadata, title: plain(form.title), submit: plain(form.submitLabel),
    blocks: form.fields.map((f, i) => ({
      type: "input", block_id: `f${i}`, label: plain(f.label), optional: !f.required,
      element: { ...element(f), action_id: `f${i}`, ...(f.placeholder && { placeholder: plain(f.placeholder) }) },
    })),
  };
  return { form, view };
}

export function formSubmission(event: SlackViewSubmitEvent) {
  const form = readForm(metadata, event.privateMetadata);
  if (!form) return;
  const state = record(record(record(event.raw.view)?.state)?.values);
  const errors: Record<string, string> = {};
  const lines = [`<@${event.user.id}>`];
  for (const [i, f] of form.fields.entries()) {
    const id = `f${i}`;
    let value = event.values[id]?.trim() ?? "";
    if (f.type === "multi_select") {
      // Eve flattens single values only.
      const selected = record(record(state?.[id])?.[id])?.selected_options;
      value = Array.isArray(selected) ? selected.map(option => option.value).join(", ") : "";
    }
    if (f.required && !value) errors[id] = `${f.label} *`;
    if (f.type === "number" && value && (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value) || !Number.isFinite(Number(value)))) {
      errors[id] = `${f.label} (123.45)`;
    }
    const answer = f.type === "person" && /^[UW][A-Z0-9]+$/.test(value) ? `<@${value}>` : escapeSlackMrkdwn(value);
    lines.push(`${escapeSlackMrkdwn(f.label)}: ${answer || "—"}`);
  }
  return { form, errors, text: lines.join("\n") };
}
