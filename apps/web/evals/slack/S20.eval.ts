import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { checkLateOpen } from "./companions";
import { fixture, schedule } from "./fixture";
import { bounded } from "./observe";

export default defineEval<typeof config>({
  description: "Pending approvals, questions and sign-ins survive unmentioned chatter.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const variants = [
        [schedule()],
        [{ toolName: "ask_question", input: { question: "Which build?", options: [
          { label: "Nightly", description: "Latest build" }, { label: "Stable", description: "Released build" }] } }],
        [{ toolName: "connector_connect", input: { service: "linear", scope: "team", language: "en" } }],
      ];
      for (const [i, tools] of variants.entries()) {
        const actor = i === 2 ? "bob" : "alice";
        const { root, session, cards } = await f.pending(tools, { actor });
        const card = cards[0], original = JSON.stringify(card.blocks);
        if (!await f.cache("follow", f.rooms.room, root)) await f.echo(f.rooms.room, root, "Earlier reply");
        const start = f.models.length;
        for (const text of ["yes", "Could you check those bullet points?"]) {
          await f.message(text, { actor, thread: root, follow: true });
        }
        f.check(f.models.length === start && JSON.stringify(card.blocks) === original && !f.receipts.length, "unmentioned messages left controls intact");

        if (i === 0) {
          const colleague = await f.turn("Waka, summarize this thread.", { actor: "bob", thread: root, follow: true });
          f.check(colleague.observed.sessionId !== session.id && colleague.call.active.userId === f.users.bob &&
            JSON.stringify(card.blocks) === original && !(await f.reminders()).length, "Bob's follow leaves Alice's request pending");
        }
        const value = i === 2 ? "waka_sign_in:cancel" : i === 1 ? "Nightly" : "approve";
        await f.click(card, value, actor);
        const resumed = await bounded(session.nextTurn(), "original control completion", f.signal, 15_000);
        f.check(resumed.events.some(e => e.type === "interaction.settled"), "original request settled from Slack");
        if (i === 0) {
          f.check((await f.reminders()).length, "legitimate approval executed exactly once", 1);
          await f.sql('DELETE FROM reminder WHERE "organizationId"=$1', f.org);
        }
        if (i === 1) f.check(JSON.stringify(resumed.toolCalls).includes("Nightly"), "selected answer reached the question");
        if (i === 2) f.check(!f.receipts.length, "cancelled sign-in executed nothing");
      }
      await checkLateOpen(f);
    });
  },
});
