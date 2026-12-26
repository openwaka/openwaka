import type { InteractionRequest } from "eve/events";

import { LOCALES, type Locale } from "../../lib/locale";
import type { OwnCall } from "./connector-judge";
import { withoutBroadcast } from "./proactive-runner";
import { cut } from "./skill-review-cards";
import { escapeName, originalThreadLink } from "./slack-attribution";
import { linkifySlackMarkdown, slackPreviewMrkdwn } from "./slack-markdown";
import type { SlackRelay } from "./slack-proactive-cache";

/** What a person reads when their answer to a colleague's question goes back (slack-relay.ts): the card and the message. */

export type RelayOption = "post_in_thread" | "tell_privately";

type Copy = {
  ask: (asker: string) => string;
  outside: string;
  /** Eve shows a button only for a label of at most 24 characters. The card writes the full one. */
  options: Record<RelayOption, { short: string; full: (asker: string) => string }>;
  says: (colleague: string) => string;
  answered: (colleague: string) => string;
};

const COPY: Record<Locale, Copy> = {
  en: {
    ask: asker => `Tell ${asker} this answer?`, outside: "The original thread is in a channel you are not in.",
    options: {
      post_in_thread: { short: "Post in thread", full: () => "Post in the original thread" },
      tell_privately: { short: "Only privately", full: asker => `Only tell ${asker} privately` },
    },
    says: colleague => `${colleague} says:`, answered: colleague => `${colleague} answered:`,
  },
  zh: {
    ask: asker => `把这个回答告诉 ${asker} 吗？`, outside: "原话题在你没有加入的频道里。",
    options: {
      post_in_thread: { short: "发到原话题", full: () => "发到原话题" },
      tell_privately: { short: "只私下告诉", full: asker => `只私下告诉 ${asker}` },
    },
    says: colleague => `${colleague} 说：`, answered: colleague => `${colleague} 回复了：`,
  },
  "pt-BR": {
    ask: asker => `Enviar esta resposta para ${asker}?`, outside: "A conversa original está em um canal do qual você não participa.",
    options: {
      post_in_thread: { short: "Publicar na conversa", full: () => "Publicar na conversa original" },
      tell_privately: { short: "Só em particular", full: asker => `Contar só para ${asker} em particular` },
    },
    says: colleague => `${colleague} diz:`, answered: colleague => `${colleague} respondeu:`,
  },
  de: {
    ask: asker => `${asker} diese Antwort mitteilen?`, outside: "Der ursprüngliche Thread ist in einem Kanal, in dem Sie nicht Mitglied sind.",
    options: {
      post_in_thread: { short: "Im Thread posten", full: () => "Im ursprünglichen Thread posten" },
      tell_privately: { short: "Nur privat", full: asker => `Nur ${asker} privat mitteilen` },
    },
    says: colleague => `${colleague} sagt:`, answered: colleague => `${colleague} hat geantwortet:`,
  },
};

/** What the asker reads, in the language of the question. Null when nothing is left to say. `mention` names them in the thread. */
export function relayMessage(relay: SlackRelay, option: RelayOption, answer: string, { mention, permalink }: { mention?: string; permalink?: string | null } = {}) {
  const text = withoutBroadcast(answer).trim();
  if (!text) return null;
  const copy = COPY[relay.locale], colleague = escapeName(relay.recipientName);
  const lead = option === "post_in_thread" ? `${mention ?? "@" + escapeName(relay.asker.name)} ${copy.says(colleague)}` : copy.answered(colleague);
  const message = lead + (text.includes("\n") ? "\n\n" : lead.endsWith("：") ? "" : " ") + text;
  return permalink ? `${message}\n\n${originalThreadLink(relay.locale, permalink)}` : message;
}

/** The start of the colleague's question on one line. The person who answers has read it in their DM. */
const quoted = ({ question }: SlackRelay) => "> " + cut(withoutBroadcast(question).replace(/\s+/g, " ").trim(), 200).text;

/** The same for the check in Autonomous, which has read neither the question nor the card. */
export function relayCall({ asker: { name }, question }: SlackRelay, option: RelayOption, answer: string): OwnCall {
  const alone = option === "tell_privately";
  return {
    action: "pass_on_answer", inStep: true,
    description: alone ? "Sends the user's answer to a colleague's question back to that colleague, in a private message."
      : "Replies in the original thread, for all colleagues in the channel to read, with the user's answer to a colleague's question. "
        + "Requested only when the user mentions the thread, topic or channel; telling the colleague is not enough.",
    reaches: alone ? `only ${name}, a colleague` : `only colleagues in that thread's channel, including ${name}`,
    input: { ["question from " + name]: question, answer, sent: alone ? "privately to " + name : "as a reply in the original thread" },
  };
}

/** The card's question. It names what is answered and holds the exact message, so one press is the whole approval. */
export function relayQuestion(relay: SlackRelay, locale: Locale, options: RelayOption[], message: string, outside: boolean) {
  const copy = COPY[locale], title = escapeName(relay.asker.name);
  return {
    title, prompt: [`**${copy.ask(title)}**`, quoted(relay), message, ...(outside ? [`_${copy.outside}_`] : [])].join("\n\n"),
    options: options.map((id, index) => ({ id, label: copy.options[id].short, ...(index === 0 && { style: "primary" as const }) })),
  };
}

type Parts = { controls: { blocks: readonly Record<string, unknown>[]; text: string } };
type Button = { text?: Record<string, unknown> };
type Asked = { status: string; answer?: { optionId?: string }; request: Pick<InteractionRequest, "prompt" | "title" | "options"> };

/** Eve's card for a question cuts its text after 200 characters. This one shows the whole message and the full button labels. */
export function slackRelayCard<T extends Parts>({ status, answer, request: { prompt, title = "", options = [] } }: Asked, parts: T): T {
  const copy = options.length && LOCALES.map(locale => COPY[locale].options).find(labels =>
    options.every(({ id, label }) => Object.hasOwn(labels, id) && labels[id as RelayOption].short === label));
  if (!copy) return parts;
  const label = (id: string) => cut(copy[id as RelayOption].full(title), 74).text;
  const [card] = parts.controls.blocks;
  const open = status === "open" && !answer && card?.type === "card";
  const chosen = options.find(({ id }) => id === answer?.optionId);
  const text = prompt + (chosen ? `\n\n✅ **${label(chosen.id)}**` : "");
  const buttons = open && { type: "actions", elements: (card.actions as Button[]).map((button, index) => ({
    ...button, text: { ...button.text, text: label(options[index]!.id) },
  })) };
  return { ...parts, controls: {
    text: slackPreviewMrkdwn(text), blocks: [{ type: "markdown", text: linkifySlackMarkdown(text) }, ...(buttons ? [buttons] : [])],
  } };
}
