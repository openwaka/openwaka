import { randomUUID } from "node:crypto";
import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { silent } from "./assertions";
import { fixture } from "./fixture";
import { scriptedTurn } from "./flows";

export default defineEval<typeof config>({
  description: "Colleague chatter in an opted-in private channel ends with no reply and no follow.",
  tags: ["slack-protocol"],
  timeoutMs: 90_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const channel = f.rooms.private;
      await f.sql(`INSERT INTO slack_channel_policy(id,organization_id,slack_team_id,slack_channel_id,reply_without_mention)
        VALUES ($1,$2,$3,$4,true)`, randomUUID(), f.org, f.team, channel);
      const text = "Bob, see you at lunch!";
      const { root, call, observed, posts } = await scriptedTurn(f,
        [[{ toolName: "no_reply", input: { reason: "Addressed to Bob" } }]], { channel, follow: true }, text);
      f.check(call.latest.includes(text) && call.latest.includes("chat between people"), "chatter and per-message guidance");
      f.check(observed.toolCalls.map(c => [c.name, c.status]), "deliberate silence", [["no_reply", "completed"]]);
      f.check(!posts.length && silent(f.calls, f.receipts) && !await f.cache("follow", channel, root), "no status, reply or follow");
      await f.message("See you there!", { channel, actor: "bob", thread: root, follow: true });
      f.check(f.models.length, "no turn for a reply in an unjoined thread", 1);
    });
  },
});
