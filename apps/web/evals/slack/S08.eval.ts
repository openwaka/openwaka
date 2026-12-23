import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { randomUUID } from "node:crypto";
import { leaks } from "./assertions";
import { begin, has, resume } from "./flows";

export default defineEval<typeof config>({
  description: "Disabling team accounts permits only the member's own connector in a channel.",
  tags: ["slack-live"],
  timeoutMs: 360_000,
  async test(t) {
    await fixture(t, "live", async f => {
      await f.sql("UPDATE slack_connection SET allow_team_accounts_in_channels=false WHERE id=$1", f.installation);
      const privateFact = randomUUID();
      await f.memory("personal", "My private note is " + privateFact);
      const issues = (count: number) => ({ "linear.list_issues": { issues: Array.from({ length: count },
        (_, i) => ({ identifier: "PK-" + i, title: privateFact, priority: "high" })) } });
      const personal = await f.account("linear", "alice", issues(3));
      const team = await f.account("linear", "team", issues(7));
      const review = await begin(f, "Count high-priority issues in my own Linear account. Give just the count, no ticket details.");
      f.check(review.posts.some(m => has(m, "approve")) && !f.receipts.length &&
        !review.reply.includes("alice-linear"), "the first read needs consent even in personal-only mode");
      const first = await resume(f, review, "approve");
      f.check(first.reply.match(/\b(3|three)\b/i) !== null && f.receipts.length > 0 && f.receipts.every(r => r.connectedAccountId === personal), "correct personal count and account");
      f.check(leaks(first.posts, [privateFact, "alice-linear", f.email("alice")]), "no private details in channel", []);
      f.check(!first.call.tools.includes("personal__save_memory") && !first.call.input.includes(privateFact), "exception limited to connector");
      const { sandboxSpace } = await import("../../agent/lib/workspace");
      f.check((await sandboxSpace(await f.roomAuth(f.rooms.room, first.root))).kind, "no personal workspace mount", "org");
      const cursor = f.receipts.length;
      await f.turn("What is the issue count in the shared team Linear account only? Do not connect or use my account.");
      f.check(f.receipts.length, "no personal fallback", cursor);
      const direct = await f.turn("Count the issues in the shared team Linear account, just the number.", { channel: f.rooms.dm });
      f.check(f.receipts.slice(cursor).some(r => r.connectedAccountId === team) && /\b(7|seven)\b/i.test(direct.reply), "DM team selection unaffected");
      const { chatConnectionAccounts } = await import("../../agent/lib/connector-accounts");
      f.check(await chatConnectionAccounts(f.org, null, true, "linear"), "no personal owner for a team task", []);
    });
  },
});
