import type { InteractionRequest } from "eve/events";

import { liveBrowserUrl } from "../../lib/browser-live";
import { escapeSlackMrkdwn } from "./approval-ux";

/**
 * The link in a hand-over message (browser-hand-over.ts), `[Open the browser](…)`. Web chat renders it. Slack and Teams
 * need their own form.
 */
export function browserLink(prompt: string) {
  const page = liveBrowserUrl("");
  const found = [...prompt.matchAll(/\[([^[\]\n]+)\]\((https?:[^\s()]+)\)/g)].find(([, , url]) => page && url.startsWith(page));
  return found ? { markdown: found[0], label: found[1], url: found[2] } : null;
}

type Block = Record<string, unknown>;
type Parts = { controls: { blocks: readonly Block[]; text: string } };
type Asked = { status: string; answer?: { optionId?: string }; request: Pick<InteractionRequest, "prompt" | "options"> };

/** Eve's card for a question cuts its text after 200 characters and shows no named link. */
export function slackBrowserCard<T extends Parts>({ status, answer, request: { prompt, options } }: Asked, parts: T): T {
  const link = browserLink(prompt);
  if (!link) return parts;
  const [card] = parts.controls.blocks;
  const open = status === "open" && !answer && card?.type === "card";
  // Once it is over the link is dead, so only what was asked and the answer stay.
  const text = open ? escapeSlackMrkdwn(prompt).replace(link.markdown, `<${link.url}|${link.label}>`)
    : escapeSlackMrkdwn(prompt.slice(0, prompt.indexOf(link.markdown)).trim())
      + (answer ? `\n:white_check_mark: *${options?.find(({ id }) => id === answer.optionId)?.label ?? ""}*` : "");
  const section = { type: "section", text: { type: "mrkdwn", verbatim: true, text } };
  return { ...parts, controls: { text, blocks: open ? [section, { type: "actions", elements: card.actions }] : [section] } };
}
