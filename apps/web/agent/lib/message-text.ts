import type { UserPart } from "eve/events";

const SLACK_START = "\n<content>\n";

const textOf = (parts: readonly UserPart[] | undefined) => parts?.flatMap((part) => part.kind === "text" ? part.text : []).join("\n") ?? "";

/** What names a Slack message. Earlier thread messages come before it, and Eve escapes these tags in what people wrote. */
export const slackMessageTs = (parts: readonly UserPart[] | undefined) => [...textOf(parts).matchAll(/\nmessage_ts: (\S+)\n<\/thread>/g)].at(-1)?.[1];

/** Slack writes a mention of Waka as its bot ID, which only the envelope explains. Outside it, that reads as somebody else. */
export function nameWaka(words: string, parts: readonly UserPart[] | undefined) {
  const bot = [...textOf(parts).matchAll(/\n<bot>\nid: ([A-Z0-9_]+)\n/g)].at(-1)?.[1];
  return bot ? words.replace(new RegExp(`<@${bot}(?:\\|[^>\\n]*)?>`, "g"), "@Setall") : words;
}

/** The words of one message. A Slack message also carries its thread history and a fresh timestamp around them. */
export function messageText(parts: readonly UserPart[] | undefined) {
  const text = textOf(parts);
  const end = /\n<\/content>\n<\/slack_message(?:_edit)?>$/.exec(text)?.index;
  const start = end === undefined ? -1 : text.lastIndexOf(SLACK_START, end);
  return (start < 0 ? text : text.slice(start + SLACK_START.length, end)).trim();
}
