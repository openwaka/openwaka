import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { Fixture, fixture } from "./fixture";
import { id } from "./slack-api";
import { visibleText } from "./assertions";
import { envelope } from "./events";
import { bounded, until } from "./observe";

export default defineEval<typeof config>({
  description: "Resolve a thread participant and a directory-only reviewer without changing membership.",
  tags: ["slack-live"],
  timeoutMs: 360_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const channel = f.rooms.private, thread = f.ts(120_000);
      f.messages.push({ channel, ts: thread, text: "I can handle the migration.", user: f.users.bob });
      const turn = await f.turn("Write a task recap here assigning Bob the migration and tagging Carol Patel for review. No issue creation.", { channel, thread });
      turn.observed.calledTool("list_team_members", { status: "completed" });
      const carol = "<@" + f.users.carol + ">";
      const reply = turn.reply.replaceAll("<@" + f.users.bob + ">", "Bob").replaceAll(carol, "Carol");
      // A structured recap may name the owner on the line immediately below the task.
      const recap = reply.replaceAll("*", "").replace(/(\btask:[^\n]+)\n[ \t]*(?:[-•] )?(owner|assignee):/gi, "$1 $2:");
      f.check(turn.reply.includes(carol) && /Bob.{0,45}migrat|migrat.{0,45}Bob/i.test(recap) &&
        /Carol.{0,45}review|review.{0,45}Carol/i.test(recap) && !/(?:owner|assignee):\s*Carol|reviewer:\s*Bob/i.test(recap),
        "renderable reviewer tag and both assignments");
      f.check(!/Carol.{0,45}(?:member|already in|joined)/i.test(reply) && !f.receipts.length &&
        (await f.members()).length === 2, "no membership inference or mutations");
      await fixture(t, "live", async other => {
        const duplicate = id("U");
        other.profiles.set(duplicate, { ...other.profiles.get(other.users.carol), id: duplicate, profile: { real_name: "Carol Patel", email: "second@example.test" } });
        const { root } = await other.message("Please tag Carol Patel to review this brief.", { channel: other.rooms.private });
        const call = await until("duplicate-name lookup", () => other.models[0], other.signal);
        const session = t.target.attach(call.active.sessionId);
        const turn = await bounded(session.nextTurn(), "clarification", other.signal, 120_000);
        turn.calledTool("list_team_members", { status: "completed" });
        if (turn.status === "awaiting-input") {
          other.check(turn.interactions.some(i => i.request.kind === "question" && i.status === "open"), "asked which reviewer");
          await until("visible question", () => other.accepted.some(p => /Carol|reviewer/i.test(visibleText(p))), other.signal);
        } else {
          turn.succeeded();
          await other.settled(call);
        }
        const text = visibleText(other.accepted);
        other.check(!text.includes("<@") && /which|clarify|two|multiple|choose/i.test(text), "clarifies duplicate names without pinging");
        if (turn.status === "awaiting-input") {
          await other.send(envelope(other, { type: "agent_session_stopped", channel: other.rooms.private,
            thread_ts: root, user: other.users.alice }));
        }
      });
      const { teamDirectory } = await import("../../agent/lib/team-directory");
      // Use a new token to force a cold directory regardless of the live turn's cache.
      const probe = new Fixture(t, f.setup);
      await probe.seed();
      for (let i = 0; i < 1010; i++) {
        const user = id("U");
        probe.profiles.set(user, { id: user, team_id: probe.team, is_restricted: false, name: "Reader " + i });
      }
      const directory = await teamDirectory(probe.org, { limit: 5 }, f.signal);
      f.check(directory.slackDirectory === "truncated" && probe.count("users.list") === 5, "five-page directory truncation");
    });
  },
});
