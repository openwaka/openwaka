import { createRequire } from "node:module";
import { resolve } from "node:path";
import { record, type Fields } from "../slack/assertions";
import { bounded, type Tool } from "../slack/observe";
import { companion, id, webSession, type Actor, type Web } from "../user-cases/fixture";
import { turn } from "./fixture";

/** Chat tools that change something a console page also changes. */
export const MANAGEMENT = ["connector_manage_account", "manage_doc", "run_scheduled_task", "user_settings", "workspace_settings", "slack_channel_settings", "update_slack_channel_settings"];
export const managed = (names: string[]) => MANAGEMENT.filter(name => names.includes(name));

/** Ask for one change, look at the card, optionally change the world, then answer it. */
export async function review(web: Web, call: Tool, label: string, options: {
  shows: string[]; answer?: "Approve" | "Deny"; before?: () => Promise<unknown>; untouched: () => Promise<boolean>;
}) {
  const f = web.f, { session, request } = await web.park([call], label);
  f.check(options.shows.filter(text => !request.prompt.includes(text)), label + " card shows the exact change", []);
  f.check(await options.untouched(), label + " waits for approval");
  await options.before?.();
  await web.send(options.answer ?? "Approve");
  const settled = await bounded(session.nextTurn(), label + " settlement", f.signal);
  const result = settled.toolCalls.find(c => c.name === call.toolName);
  return { status: result?.status, output: record(result?.output), text: JSON.stringify(result?.output ?? null) };
}

/** A call that must end without a card. */
export async function direct(web: Web, call: Tool, label: string) {
  const { observed, open } = await turn(web, [[call]], label);
  web.f.check(open.length, label + " shows no card", 0);
  const result = observed.toolCalls.find(c => c.name === call.toolName);
  return { status: result?.status, output: record(result?.output), text: JSON.stringify(result?.output ?? null) };
}

/** The management tools a scheduled run of this member's task would get. */
export async function scheduledTools(actor: Actor) {
  const { dynamicEvaluate } = createRequire(createRequire(resolve("package.json")).resolve("eve/tools"))("#dynamic/definition.js");
  const session = await webSession(actor);
  Object.assign(session.auth.current.attributes, { scheduledOccurrenceId: id() });
  const names: string[] = [];
  for (const file of ["connectors", "docs", "reminders", "user_settings", "workspace_settings", "slack_channel_settings"]) {
    const { default: definition } = companion<{ default: unknown }>(`./agent/tools/${file}.ts`);
    const tools: Fields | null = await dynamicEvaluate(definition)({ session, memo: (_: unknown, read: () => unknown) => read() });
    names.push(...Object.keys(tools ?? {}));
  }
  return names;
}
