import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture, schedule } from "./fixture";
import { has, post, preview, question, reject } from "./flows";
import { bounded, until } from "./observe";

export default defineEval<typeof config>({
  description: "A bystander cannot resolve or erase the requester's live controls.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    // A redirect can enqueue a fresh turn after withdrawing the request. Use
    // a distinct team per branch so it cannot consume the next script.
    for (const mode of ["idle", "active", "question"]) {
      await fixture(t, "protocol", async f => {
        const asking = mode === "question";
        const alice = await f.pending([asking ? question() : schedule()], { channel: f.rooms.room });
        const msg = alice.cards[0], original = JSON.stringify(msg.blocks);
        const bob = mode === "active" ? await f.pending([schedule("Other check")], { actor: "bob", thread: alice.root }) : null;
        const value = asking ? "Stable" : "approve";
        const before = f.calls.length;
        await f.click(msg, value, "bob");
        f.check(f.calls.slice(before).some(c => c.op === "chat.postEphemeral" && c.ok &&
          c.fields.user === f.users.bob && c.fields.channel === f.rooms.room && c.fields.thread_ts === alice.root),
          mode + " bystander gets a private explanation");
        f.check(!(await f.reminders()).length && !f.receipts.length && alice.session.pendingInteractions.length === 1 &&
          (!bob || bob.session.pendingInteractions.length === 1), mode + " cannot settle another member's request");
        if (bob) f.check(has(bob.cards[0], "deny") && f.messages.includes(bob.cards[0]), "Bob keeps his own active controls");
        const live = f.messages.includes(msg) && original === JSON.stringify(msg.blocks);
        f.check(live, "N2 " + mode + " retains original buttons");
        if (live) {
          await f.click(msg, value);
          const resumed = await bounded(alice.session.nextTurn(), "Alice's answer", f.signal, 12_000);
          f.check(resumed.events.some(e => e.type === "interaction.settled") &&
            (asking ? JSON.stringify(resumed.toolCalls).includes("Stable") : (await f.reminders()).length === 1), mode + " Alice succeeds via current message");
        } else f.check(false, mode + " Alice cannot use missing controls");
        f.script = () => "Request closed.";
        for (const [pending, actor] of [[alice, "alice"], [bob, "bob"]] as const) {
          if (!pending) continue;
          if (pending === alice && live) {
            await f.settled(pending.call);
            continue;
          }
          if (actor === "bob" && has(pending.cards[0], "deny")) await f.click(pending.cards[0], "deny", actor);
          else await f.message("Drop that request. New topic: say hello.", { thread: pending.root, actor });
          await bounded(pending.session.nextTurn(), "cleanup after mismatched answer", f.signal);
          await until("stop pending request", async () => !(await f.active()).some(row => row.sessionId === pending.session.id), f.signal);
        }
      });
    }
    await fixture(t, "protocol", async f => {
      const draft = await preview(f, "Private review");
      if (draft.review) {
        await f.click(draft.review, post, "bob");
        f.check(f.messages.includes(draft.review) && !f.messages.some(m => m.thread_ts === draft.root && m.user === f.users.bot),
          "synthetic requester mismatch leaves DM review untouched");
        await f.click(draft.review, reject);
      }
    });
  },
});
