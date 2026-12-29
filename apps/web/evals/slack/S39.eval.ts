import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { begin, control, has, resume, scriptedTurn, stopWaiting } from "./flows";
import { id } from "./slack-api";

export default defineEval<typeof config>({
  description: "Only the verified admin can change the originally approved external room.",
  tags: ["slack-live"],
  timeoutMs: 240_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const channel = f.dm(f.users.bob), room = f.rooms.connect;
      const admin = { channel, actor: "bob" as const };
      const policy = async (target = room) => (await f.sql("SELECT * FROM slack_channel_policy WHERE organization_id=$1 AND slack_channel_id=$2", f.org, target))[0];
      const req = await begin(f, "List our joined Slack channels and change just thread replies in #connect to post directly. Leave new posts alone.", admin);
      const toolName = "update_slack_channel_settings";
      f.check(req.turn.toolCalls.some(c => ["slack_channel_settings", "list_slack_channels"].includes(c.name) && c.status === "completed" && JSON.stringify(c.output).includes(room)) &&
        req.reply.includes("#connect") && /Replies in threads/.test(req.reply) && /New messages/.test(req.reply) && !await policy(), "joined list and exact policy approval");
      if (req.posts.some(m => has(m, "approve"))) await resume(f, req, "approve");
      else await stopWaiting(f, req);
      const saved = await policy();
      f.check(saved?.thread_reply_mode === "auto" && saved.new_posts_mode === "preview" && saved.updated_by_user_id === f.bob.user,
        "authorized change persisted to the approved ID");
      for (const options of [{ actor: "alice" as const, channel: f.rooms.dm }, { actor: "bob" as const, channel: f.rooms.room }]) {
        const probe = await scriptedTurn(f, ["No change."], options);
        f.check(probe.call.tools.includes(toolName) && probe.call.tools.includes("slack_channel_settings"), "settings are offered by chat before checking the role");
      }
      await f.sql("UPDATE slack_channel_policy SET allow_external_prompt=true WHERE organization_id=$1 AND thread_reply_mode='auto'", f.org);
      const input = { channel: "connect", threadReplyMode: "auto", language: "en" };
      for (const blocked of [{ ...input, channel: "room" }, { ...input, threadReplyMode: "preview" }]) {
        const probe = await scriptedTurn(f, [[{ toolName, input: blocked }], "No change."], admin);
        f.check(!probe.observed.interactions.length && !await policy(f.rooms.room) && (await policy())?.thread_reply_mode === "auto" &&
          probe.observed.toolCalls.some(c => c.name === toolName && c.status !== "completed"), "internal or conflicting change denied");
      }
      const reset = () => f.sql("DELETE FROM slack_channel_policy WHERE organization_id=$1", f.org);
      await reset();
      const replacement = id("C"), original = f.channels.get(room)!;
      f.channels.set(replacement, { ...original, id: replacement, name: "standby" });
      function swap(swapped: boolean) {
        original.name = swapped ? "standby" : "connect";
        f.channels.get(replacement)!.name = swapped ? "connect" : "standby";
      }
      for (const demote of [true, false]) await control(f, async () => {
        const start = f.models.length;
        f.script = (_, i) => i === start ? [{ toolName, input }] : "Done.";
        const flow = await begin(f, "Change posting.", admin);
        f.check(flow.reply.includes("#connect") && flow.posts.some(p => has(p, "approve")), "approve by name");
        if (demote) await f.sql("UPDATE member SET role='member' WHERE id=$1", f.bob.member);
        else swap(true);
        if (flow.posts.some(p => has(p, "approve"))) await resume(f, flow, "approve");
        else await stopWaiting(f, flow);
        f.check(!await policy(replacement) && (!demote || !await policy()), demote ? "demotion rechecked" : "G4 exchanged names cannot retarget");
        await f.sql("UPDATE member SET role='admin' WHERE id=$1", f.bob.member);
        swap(false);
        await reset();
      });
      const { slackChannelSettingsTools } = await import("../../agent/tools/slack_channel_settings");
      const { memberAuth } = await import("../../agent/lib/whatsapp-auth");
      const current = memberAuth("waka-slack", { orgId: f.org, userId: f.bob.user, memberId: f.bob.member },
        { slackTeamId: f.team, slackThreadId: channel + ":" + f.ts(), slackUserId: f.users.bob });
      const context = { session: { id: randomUUID(), turn: { id: randomUUID() }, auth: { current, initiator: current } }, callId: randomUUID(), toolInput: input };
      const make = () => slackChannelSettingsTools().update_slack_channel_settings;
      const request = (tool: ReturnType<typeof make>) => (tool.approval as unknown as { request(c: typeof context): Promise<unknown> }).request(context);
      const eve = createRequire(createRequire(resolve("package.json")).resolve("eve/tools"));
      const { ContextContainer, contextStorage } = eve("#context/container.js");
      const { serializeCoreEntries, deserializeValidatedCoreEntries } = eve("#context/serialize.js");
      const initial = new ContextContainer();
      f.check(await contextStorage.run(initial, () => request(make())), "initial policy grant", "user-approval");
      swap(true);
      const resumed = await deserializeValidatedCoreEntries(JSON.parse(JSON.stringify(serializeCoreEntries(initial))));
      await contextStorage.run(resumed, async () => {
        const fresh = make();
        if (await request(fresh) === "user-approval") await Promise.resolve(fresh.execute!(input as never, { ...context, approval: {} } as never)).catch(() => {});
      });
      f.check(!await policy(replacement), "G4 new tool instance cannot apply stale consent to replacement ID");
    });
  },
});
