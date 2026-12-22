import { createRequire } from "node:module";
import { resolve } from "node:path";
import { defaultNamespace } from "eve/memory";
import type { ToolContext } from "eve/tools";
import { id, type Case, type Session } from "./fixture";

export async function room(f: Case) {
  const slack = await f.slack();
  const channel = slack.rooms.connect, thread = slack.ts();
  await f.sql("UPDATE slack_connection SET allow_external_channels=true WHERE id=$1", slack.installation);
  await f.sql(`INSERT INTO slack_channel_policy(id,organization_id,slack_team_id,slack_channel_id,allow_external_prompt,thread_reply_mode)
    VALUES ($1,$2,$3,$4,true,'auto')`, id(), slack.org, slack.team, channel);
  const { memberAuth } = await import("../../agent/lib/whatsapp-auth");
  function guest(actor: "priya" | "partner", sessionId = id()) {
    const current = memberAuth("waka-slack", { orgId: slack.org, userId: null, memberId: null },
      { slackExternalSender: "true", slackTeamId: slack.team, slackUserId: slack.users[actor], slackThreadId: channel + ":" + thread });
    return { id: sessionId, auth: { current, initiator: current } };
  }
  return { slack, guest, channel, thread, revoke: () =>
    f.sql("UPDATE slack_channel_policy SET allow_external_prompt=false WHERE organization_id=$1 AND slack_channel_id=$2", slack.org, channel) };
}

export async function memory(f: Case, session: Session, slot: "organization" | "personal" | "channel") {
  const { conversationMemory } = await import("../../agent/lib/memory-slot");
  const { memoryBackend } = await import("../../agent/lib/memory-store");
  const { memoryGrant, recordOrgMemoryWritable } = await import("../../agent/lib/memory-scope");
  const grant = await memoryGrant(slot, session.auth, f.signal, true);
  if (!grant?.writable) throw new Error("Missing writable memory grant for " + slot);
  if (slot === "organization") await recordOrgMemoryWritable(session.id, session.auth, true);
  const eve = createRequire(createRequire(resolve("package.json")).resolve("eve/evals"));
  const namespace = defaultNamespace({ appRoot: "openwaka", node: "__root__", slot });
  const scope = eve("#memory/state.js").createMemoryScope({ slot, namespace, scope: grant.scope });
  const ctx = { session, channel: { kind: "channel:web" as const, metadata: {} }, abortSignal: f.signal, memory: { slot, scope } };
  const tools = await conversationMemory(slot, "Notes").provider.tools(ctx);
  if (!tools) throw new Error("Expected memory tools");
  const backend = memoryBackend(), key: string = scope.key;
  return { key, grant, backend, read: () => backend.read({ key, signal: f.signal }),
    save: (text: string) => tools.save_memory.execute({ text }, { abortSignal: f.signal } as ToolContext) };
}

export async function fund(f: Case, orgId: string, amount: number) {
  await f.sql(`INSERT INTO credit_grant(id,"organizationId",source,"amountMicros","remainingMicros")
    VALUES ($1,$2,'manual',$3,$3)`, id(), orgId, amount);
}
