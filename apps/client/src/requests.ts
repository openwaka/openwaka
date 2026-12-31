import { cleanup, effect, signal } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { WaitingRequests } from "../../../packages/protocol/src/api";
import { CHAT_APPS } from "../../../packages/protocol/src/run-problem";
import { splitScript } from "../../../packages/protocol/src/script-approval";
import type { ChatPromptOption } from "../../../packages/protocol/src/web-chat";
import type { OpenPrompt } from "./chat";
import { api, get, whileOpen } from "./session";

const REQUESTS = "/eve/v1/web/requests";
const REFRESH_MS = 30_000;
/** How long an answer may take to reach the chat app's conversation. */
const ANSWER_MS = 20_000;
const NOTE_MS = 6_000;

type Item = WaitingRequests["items"][number];
/** A request from a private chat in another app, in the shape of the conversation's own. `from` names that app, and `run` the run of a job that asks. */
export type AwayRequest = OpenPrompt & { from: string; run?: string };

function asRequest({ key, platform, run, text, options }: Item): AwayRequest {
  const script = splitScript(text);
  const rawLines = (script?.text ?? text).replace(/\r\n/g, "\n").split("\n").map((line) => line.trimEnd());
  while (rawLines.length && !rawLines[0]!.trim()) rawLines.shift();
  while (rawLines.length && !rawLines.at(-1)!.trim()) rawLines.pop();
  const [first = "", ...rest] = rawLines;
  while (rest.length && !rest[0]!.trim()) rest.shift();
  // Keep indented multiline message bodies (and blank paragraph lines inside them) together so a body line
  // like "To: ..." stays clearly indented under its label instead of looking like a card field.
  const details: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const line = rest[i]!;
    if (!line.trim()) {
      if (details.length && rest[i + 1]?.startsWith("  ") && !details[details.length - 1]!.endsWith("\n")) {
        details[details.length - 1] += "\n";
      }
      continue;
    }
    if (line.startsWith("  ") && details.length) {
      details[details.length - 1] += "\n" + line;
    } else {
      details.push(line.trim());
    }
  }
  const heading = first.trim();
  const body = [heading, ...rest].filter((line, i, all) => line.trim() || (i > 0 && all[i - 1]!.trim())).join("\n");
  return {
    id: key, from: CHAT_APPS[platform], run, about: null, apart: true, batch: null,
    prompt: {
      kind: "approval", body,
      options: options.map(({ id, label }, index) => ({ index: index + 1, label, tone: index ? "default" : "primary", answer: { interactionId: key, optionId: id } })),
    },
    card: { intro: "", heading, details: script ? [...details, script.source] : details },
  };
}

/** What waits for the person in their private chats with Setall in Telegram, Slack and the other chat apps. An answer can change how a job stands, so `onAnswer` follows it. */
export function createRequests(onAnswer: () => void) {
  const items = signal<AwayRequest[]>([]);
  /** The request whose answer is on its way. */
  const answering = signal<string | null>(null);
  const failed = signal<string | null>(null);
  /** What came of the last answer, for a moment. */
  const note = signal("");
  let closed = false;

  async function refresh() {
    // A failure keeps the list. The next refresh corrects it.
    const next = await get<WaitingRequests>(REQUESTS).then((body) => body.items.map(asRequest)).catch(() => null);
    if (!next || closed) return false;
    // The same requests must not redraw a card that someone is reading.
    if (next.map((item) => item.id).join() !== items().map((item) => item.id).join()) items.set(next);
    return true;
  }

  /** The card goes only when the server no longer lists the request, so it never claims an answer that did not arrive. */
  async function answer(request: AwayRequest, option: ChatPromptOption) {
    if (answering()) return;
    failed.set(null);
    answering.set(request.id);
    const response = await api(REQUESTS, { method: "POST", body: { key: request.id, optionId: option.answer!.optionId } }).catch(() => null);
    const late = response?.status === 409;
    const until = Date.now() + (response?.ok || late ? ANSWER_MS : 0);
    let done = false;
    for (let wait = 400; !closed && !done && Date.now() < until; wait = Math.min(wait * 2, 2_000)) {
      done = await refresh() && !items().some((item) => item.id === request.id);
      if (!done) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (closed) return;
    answering.set(null);
    if (!done) {
      Haptics.notification("error");
      return failed.set(request.id);
    }
    note.set(late ? t("face.answered") : t("face.away_done", { app: request.from }));
    onAnswer();
  }

  effect(() => {
    if (!note()) return;
    const timer = setTimeout(() => note.set(""), NOTE_MS);
    cleanup(() => clearTimeout(timer));
  });
  whileOpen(REFRESH_MS, () => { if (!answering()) void refresh(); });
  cleanup(() => { closed = true; });

  return { items: () => items(), answering, failed, note, refresh, answer };
}

export type Requests = ReturnType<typeof createRequests>;
