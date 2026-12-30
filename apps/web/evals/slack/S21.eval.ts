import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture, schedule } from "./fixture";
import { bounded, until } from "./observe";

export default defineEval<typeof config>({
  description: "Typed option labels and numbers must be addressed to the installation bot.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      for (const [dm, text, decision, laterClick] of [
        [false, "Approve", "approve"], [true, "1", "approve"], [false, "Deny", "deny"], [true, "2", "deny"],
        [false, "<@" + f.users.bob + "> yes", null, "deny"], [true, "<@" + f.users.bob + "> no", null, "approve"],
        [false, '"yes"', null], [true, "not yet", null], [false, "yes", null], [false, "New topic: summarize the release", null],
      ] as const) {
        const channel = dm ? f.rooms.dm : f.rooms.room;
        const task = schedule();
        if (dm) task.input.visibility = "personal";
        const { root, session, cards } = await f.pending([task], { channel });
        const files = !decision && text === "yes" ? [f.file(channel, "note.txt", "text/plain", Buffer.from("release"))] : undefined;
        await f.message(text, { channel, thread: root, files });
        if (laterClick) {
          // Choose the opposite outcome to prove the original control still owns the decision.
          f.check(session.pendingInteractions.length === 1 && !(await f.reminders()).length, "redirected decision leaves the request pending");
          await f.click(cards[0], laterClick);
        }
        const resumed = await bounded(session.nextTurn(), "typed decision or withdrawal", f.signal, 12_000);
        const settlements = resumed.events.filter(e => e.type === "interaction.settled");
        const answers = JSON.stringify(settlements);
        const title = (dm ? "DM " : "channel ") + (files ? "attachment" : text);
        const expected = laterClick ?? decision;
        f.check(settlements.length === 1 && (expected ? answers.includes('"' + expected + '"') : !/"(approve|deny)"/.test(answers)), title + " decision");
        f.check((await f.reminders()).length, title + " actual writes", expected === "approve" ? 1 : 0);
        // Without a decision model an ambiguous follow-up can leave a fresh proposal.
        // Decline it explicitly so no renderer or authorization leaks into the next case.
        if (session.pendingInteractions.length) {
          f.check(!expected && session.pendingInteractions.length === 1 &&
            session.pendingInteractions[0].interactionId !== settlements[0]?.data.interactionId, title + " fresh review only");
          await f.message("Deny", { channel, thread: root });
          await bounded(session.nextTurn(), "decline renewed proposal", f.signal, 12_000);
          f.check(!session.pendingInteractions.length && !(await f.reminders()).length, title + " declined without writes");
        }
        await f.sql('DELETE FROM reminder WHERE "organizationId"=$1', f.org);
      }
      for (const channel of [f.rooms.room, f.rooms.dm]) {
        for (const decision of ["approve", "deny"] as const) {
          const task = schedule();
          if (channel === f.rooms.dm) task.input.visibility = "personal";
          const { session, cards } = await f.pending([task], { channel });
          await f.click(cards[0], decision);
          const reply = await bounded(session.nextTurn(), "button decision", f.signal, 12_000);
          const settled = reply.events.filter(e => e.type === "interaction.settled");
          const outcome = decision === "approve" ? "accepted" : "declined";
          const label = (channel === f.rooms.dm ? "DM" : "channel") + " button " + decision;
          f.check(settled.length === 1 && settled[0].data.outcome === outcome && !session.pendingInteractions.length, label);
          f.check((await f.reminders()).length, label + " actual writes", decision === "approve" ? 1 : 0);
          await f.sql('DELETE FROM reminder WHERE "organizationId"=$1', f.org);
        }
      }
      const { trackOpenedInteraction, resolveTypedApprovalInput } = await import("../../agent/lib/approval-ux");
      for (const kind of ["question", "sign-in"]) {
        const state = {};
        trackOpenedInteraction(state, { kind: "approval", interactionId: "request", options: [{ id: "approve", label: "Approve" }] }, "en");
        trackOpenedInteraction(state, { kind, interactionId: "other" }, "en");
        const resolution = resolveTypedApprovalInput(state, "Approve");
        f.check(resolution.kind, kind + " precedence in typed approval selection", kind === "question" ? "passthrough" : "answer");
      }
      const two = await f.pending([schedule("Morning"), schedule("Evening")]);
      const before = f.models.length, hints = f.ephemeral.length;
      await f.message("Approve", { thread: two.root });
      await until("ambiguity response", () => f.ephemeral.length > hints || f.models.length > before, f.signal, 10_000).catch(() => false);
      f.check(two.session.pendingInteractions.length === 2 && f.ephemeral.length === hints + 1 && f.models.length === before &&
        f.calls.some(c => c.op === "chat.postEphemeral" && c.fields.user === f.users.alice && c.fields.thread_ts === two.root) &&
        (await f.reminders()).length === 0, "two approvals require a private ambiguity hint and no execution");
      await f.message("Drop both requests. New topic: confirm receipt.", { thread: two.root });
      const withdrawn = await bounded(two.session.nextTurn(), "withdraw ambiguous requests", f.signal, 12_000);
      f.check(withdrawn.events.filter(e => e.type === "interaction.settled").length === 2 &&
        !(await f.reminders()).length, "redirect settles both without executing");
    });
  },
});
