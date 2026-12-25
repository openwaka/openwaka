import type { UserPart } from "eve/events";

const SLACK_START = "\n<content>\n";

/** The words of one message. A Slack message also carries its thread history and a fresh timestamp around them. */
export function messageText(parts: readonly UserPart[] | undefined) {
  const text = parts?.flatMap((part) => part.kind === "text" ? part.text : []).join("\n") ?? "";
  const end = /\n<\/content>\n<\/slack_message(?:_edit)?>$/.exec(text)?.index;
  const start = end === undefined ? -1 : text.lastIndexOf(SLACK_START, end);
  return (start < 0 ? text : text.slice(start + SLACK_START.length, end)).trim();
}
