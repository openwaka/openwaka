import type { EveEvalSession, EveEvalTurn } from "eve/evals";
import { action } from "./events";
import type { Fixture, Options } from "./fixture";
import { bounded, until, type Model, type Tool } from "./observe";
import { nodes, visibleText, type Fields } from "./assertions";
import type { Actor, Message } from "./slack-api";

export const post = "waka_ext_review_post";
export const reject = "waka_ext_review_reject";
export const auto = "waka_ext_review_post_auto";
export const has = (msg: Message, value: string) =>
  nodes(msg.blocks).some(n => n.action_id === value || (n.type === "button" && n.value === value));
export function card(f: Fixture, value: string, start = 0) {
  return f.messages.findLast(m => f.accepted.indexOf(m) >= start && has(m, value));
}

export async function control<T>(f: Fixture, run: () => Promise<T>) {
  const original = f.script, before = f.scriptedControl;
  f.scriptedControl = true;
  try { return await run(); }
  finally { f.scriptedControl = before; f.script = original; }
}

export function scriptedTurn(f: Fixture, steps: (string | Tool[])[], options: Options = {}, text = "Complete the requested work.") {
  return control(f, () => {
    const from = f.models.length;
    f.script = (_, i) => steps[i - from] ?? "Done.";
    return f.turn(text, options);
  });
}

export async function preview(f: Fixture, text: string, actor: Actor = "alice", steps: (string | Tool[])[] = [text]) {
  const start = f.accepted.length;
  const turn = await scriptedTurn(f, steps, { channel: f.rooms.connect, actor });
  const review = card(f, post, start);
  f.check(!!review && review.channel === f.dm(f.users[actor]) && !turn.posts.some(p => p.channel === f.rooms.connect),
    "review held in requester's DM");
  return { ...turn, review };
}

export function reviewKey(review: Message) {
  return nodes(review.blocks).find(n => n.action_id === post)?.value as string;
}

export async function click(f: Fixture, msg: Message, value: string, actor: Actor = "alice", selected?: string[]) {
  const button = nodes(msg.blocks).find(n => n.type === "button" && (n.value === value || n.action_id === value));
  if (!button) throw new Error("Missing current control " + value);
  const payload = action(f, msg, f.users[actor], button, selected);
  await f.send(payload);
  return payload;
}

/** Press Connect on a sign-in card and return the link from the private message only the person who pressed sees. */
export async function connectLink(f: Fixture, msg: Message, actor: Actor) {
  const from = f.ephemeral.length;
  await click(f, msg, "waka_sign_in:open", actor);
  const find = () => f.ephemeral.slice(from).find(m => has(m, "waka_sign_in:page"));
  await until("private sign-in link", () => !!find(), f.signal, 10_000);
  const notice = find()!;
  const url = new URL(String(nodes(notice.blocks).find(n => n.action_id === "waka_sign_in:page")!.url));
  if (url.origin !== f.origin) throw new Error("Unexpected sign-in link origin");
  return { notice, token: url.pathname.split("/").at(-1)! };
}

export type Flow = {
  root: string; channel: string; actor: Actor; call: Model; session: EveEvalSession;
  turn: EveEvalTurn; posts: Message[]; reply: string; start: number;
};

export async function begin(f: Fixture, text: string, options: Options = {}): Promise<Flow> {
  const from = f.models.length, start = f.accepted.length;
  const { root } = await f.message(text, options);
  const call = await until("interactive model request", () => f.models[from], f.signal);
  const session = f.sessions.get(call.active.sessionId) ?? f.t.target.attach(call.active.sessionId);
  f.sessions.set(session.id, session);
  return boundary(f, { root, channel: options.channel ?? f.rooms.room, actor: options.actor ?? "alice", call, session, start });
}

async function boundary(f: Fixture, flow: Omit<Flow, "turn" | "posts" | "reply">): Promise<Flow> {
  const turn = await bounded(flow.session.nextTurn(), "interactive session boundary", f.signal, 120_000);
  if (turn.status === "awaiting-input") {
    await until("visible controls", () => f.accepted.slice(flow.start).some(m => nodes(m.blocks).some(n =>
      n.type === "button" || n.type === "radio_buttons" || n.type === "static_select")), f.signal, 8_000);
  } else {
    await until("interactive renderer", async () => !(await f.active()).some(r => r.sessionId === flow.session.id),
      f.signal, 15_000);
  }
  const posts = f.accepted.slice(flow.start), reply = visibleText(posts);
  f.t.log(JSON.stringify({ stage: turn.status, tools: turn.toolCalls.map(c => [c.name, c.status]),
    interactions: turn.interactions.map(i => [i.request.kind, i.status]), reply: reply.replace(/https?:\/\/\S+/g, "[link]").slice(0, 500) }));
  return { ...flow, turn, posts, reply };
}

export async function resume(f: Fixture, flow: Flow, button: string, selected?: string[]) {
  const current = flow.posts.find(m => has(m, button));
  if (!current) throw new Error("Missing " + button + " control");
  const start = f.accepted.length;
  await click(f, current, button, flow.actor, selected);
  return boundary(f, { ...flow, start });
}

export async function stopWaiting(f: Fixture, flow: Flow) {
  if (flow.turn.status !== "awaiting-input") return;
  await control(f, async () => {
    f.script = () => "Stopped.";
    await f.message("Withdraw that request. New topic: say hello.", { actor: flow.actor, channel: flow.channel, thread: flow.root });
    await bounded(flow.session.nextTurn(), "withdraw pending input", f.signal);
  });
  await until("stop unresolved request", async () => !(await f.active()).some(r => r.sessionId === flow.session.id), f.signal);
}

export async function selectedOption(f: Fixture, flow: Flow, match: RegExp) {
  const start = f.accepted.length;
  const question = flow.posts.find(p => nodes(p.blocks).some(n => Array.isArray(n.options)));
  const option = nodes(question?.blocks).find(n => n.value && match.test(visibleText(n)));
  if (!question || !option) throw new Error("No matching question option");
  await f.click(question, String(option.value), flow.actor);
  return boundary(f, { ...flow, start });
}

export async function next(f: Fixture, flow: Flow, start: number) {
  return boundary(f, { ...flow, start });
}

export type Doc = { id: string; title: string; visibility: string; number: number; sha256: string; version: string };
export function docs(f: Fixture) {
  return f.sql<Doc>('SELECT d.id,d.title,d.visibility,v.number,v.sha256,v.id AS version FROM doc d JOIN doc_version v ON v."docId"=d.id WHERE d."organizationId"=$1 ORDER BY v.number DESC', f.org);
}

export function question(): Tool {
  return { toolName: "ask_question", input: { question: "Which build?", options: [
    { label: "Stable", description: "Released build" }, { label: "Nightly", description: "Latest build" }] } };
}
export function publish(title: string): Tool {
  return { toolName: "publish_doc", input: { title, markdown: "# " + title + "\n\nOriginal launch details." } };
}
export function execute(actionId: string, input: Fields, scope = "team"): Tool {
  return { toolName: "connector_execute_action", input: { actionId, input, scope, language: "en" } };
}
