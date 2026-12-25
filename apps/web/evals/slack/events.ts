import { createHmac, randomUUID } from "node:crypto";
import type { EveEvalContext } from "eve/evals";
import { nodes, type Fields } from "./assertions";
import type { Message, SlackApi } from "./slack-api";
import { bounded } from "./observe";

export function envelope(api: SlackApi, event: Fields, team = api.team, app = api.app) {
  return { type: "event_callback", team_id: team, api_app_id: app, event_id: randomUUID(), event,
    authorizations: [{ team_id: team, user_id: api.users.bot, is_bot: true }] };
}

export function action(api: SlackApi, message: Message, user: string, button: Fields, selected?: string[]) {
  const values: Record<string, Fields> = {};
  for (const block of nodes(message.blocks).filter(b => b.block_id)) {
    for (const control of nodes(block).filter(c => c.type === "checkboxes")) {
      const options = selected ? (control.options as Fields[]).filter(o => selected.includes(String(o.value))) : control.initial_options;
      (values[String(block.block_id)] ??= {})[String(control.action_id)] = { type: control.type, selected_options: options ?? [] };
    }
  }
  const path = "/callback/" + api.team + "/" + randomUUID();
  api.callbacks.set(path, message);
  return { type: "block_actions", api_app_id: api.app, user: { id: user }, team: { id: api.team },
    channel: { id: message.channel }, message: structuredClone(message),
    response_url: api.origin + path, trigger_id: randomUUID(),
    container: { type: "message", channel_id: message.channel, message_ts: message.ts, thread_ts: message.thread_ts },
    actions: [{ ...button, action_ts: api.ts() }], state: { values } };
}

export function signed(payload: Fields, options: { stale?: boolean; bad?: boolean } = {}) {
  const form = payload.type === "block_actions";
  const json = JSON.stringify(payload);
  const body = form ? new URLSearchParams({ payload: json }).toString() : json;
  const time = String(Math.floor(Date.now() / 1000) - (options.stale ? 360 : 0));
  const mac = createHmac("sha256", process.env.SLACK_SIGNING_SECRET!).update("v0:" + time + ":" + body).digest("hex");
  return { body, headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
    "x-slack-request-timestamp": time, "x-slack-signature": "v0=" + (options.bad ? "0".repeat(64) : mac) } };
}

export async function dispatch(t: EveEvalContext, tasks: Map<string, Promise<unknown>[]>, request: ReturnType<typeof signed>, retry = false, onAck?: () => void) {
  const key = randomUUID(), work: Promise<unknown>[] = [];
  tasks.set(key, work);
  try {
    const response = await t.target.fetch("/eve/v1/slack", { ...request, method: "POST", signal: t.abortSignal,
      headers: { ...request.headers, "x-eval-dispatch": key, ...(retry && { "x-slack-retry-num": "1" }) } });
    const text = await response.text();
    onAck?.();
    await bounded(Promise.all(work), "webhook background dispatch", t.abortSignal, 45_000);
    return { status: response.status, text, tasks: work.length };
  } finally {
    tasks.delete(key);
  }
}
