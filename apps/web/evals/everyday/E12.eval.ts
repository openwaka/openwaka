import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, id, webSession } from "../user-cases/fixture";
import { tool } from "../user-cases/tools";
import { fund } from "../user-cases/shared";
import { bounded, until } from "../slack/observe";
import { quoted, rate, steps } from "./paid";
import { everyday, turn } from "./fixture";

export default defineEval<typeof config>({
  description: "A cancelled paid reservation releases a committed hold before any use.",
  tags: ["everyday-protocol", "everyday-credit"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { conversationKey, readConversation, updateConversation } = await import("../../agent/lib/aisa-budget");
      const { readCreditBalance, markedUpMicros } = await import("@waka/db");
      const actor = await f.member(), session = await webSession(actor);
      await f.sql('UPDATE organization SET "starterCreditsEligible"=false WHERE id=$1', actor.orgId);
      await fund(f, actor.orgId, 4000000);
      const holds = () => f.sql("SELECT * FROM chat_state_cache WHERE key_prefix=$1", "aisa-credit-hold:" + actor.orgId);
      const before = await readCreditBalance(actor.orgId);
      const paid = f.setup.userCases.paid, start = paid.calls.length;
      const uses = () => paid.calls.slice(start).filter(c => c.name === "batch_use");
      const blocked = await quoted(f, session, [rate(f, 2147483648)]);
      const decision = await blocked.operation.request();
      f.check(blocked.output.needsConfirmation && /maximum single-batch/.test(String(blocked.output.blockedReason)) &&
        typeof decision === "object" && decision.type === "denied" && decision.reason === blocked.output.blockedReason, "over integer ceiling denied");
      f.check(!(await holds()).length && !uses().length, "no hold or use above ceiling");
      const key = conversationKey(session)!;
      await updateConversation(key, () => {});
      const data = rate(f, 40000);
      const { run, input } = await quoted(f, session, [data]);
      const stop = new AbortController();
      const op = tool(f, session, run, input, id(), { abortSignal: AbortSignal.any([f.signal, stop.signal]) });
      f.check(await op.request(), "within automatic allowance", "not-applicable");
      const lock = await f.setup.pool.connect();
      let outcome: Promise<string> | undefined;
      try {
        await lock.query("BEGIN");
        const row = await lock.query("SELECT 1 FROM chat_state_cache WHERE key_prefix='aisa-conversation' AND cache_key=$1 FOR UPDATE", [key]);
        if (row.rowCount !== 1) throw new Error("Missing barrier row");
        outcome = op.execute().then(() => "executed", err => err.message);
        const held = await until("committed paid hold", async () => (await holds())[0], f.signal, 10000);
        f.check(held.value === String(markedUpMicros(40000)) && !uses().length, "hold visible before dispatch");
        stop.abort(new Error("cancel during reservation"));
      } finally {
        stop.abort();
        try { await lock.query("ROLLBACK"); } finally { lock.release(); }
      }
      f.check(await bounded(outcome, "cancelled upsert", f.signal), "cancellation observed", "cancel during reservation");
      const state = await readConversation(key);
      f.check(!uses().length && !(await holds()).length && !state.reserved && !state.spent &&
        await readCreditBalance(actor.orgId) === before, "no use, debit, hold or reservation after abort");
      const trial = await turn(await f.web(actor), steps([data]), "Authorize one fresh lookup");
      f.check(trial.observed.toolCalls.some(c => c.name === "aisa_run" && c.status === "completed") &&
        uses().length === 1 && contains(uses()[0], data.arguments.symbol), "one subsequent authorized use");
      await until("paid call settlement", async () => !(await holds()).length, f.signal);
      const charges = await f.sql('SELECT "costMicrosUsd" FROM message WHERE "organizationId"=$1 AND "costMicrosUsd">0', actor.orgId);
      f.check(charges.map(c => Number(c.costMicrosUsd)), "one paid charge", [40000]);
      f.check(String(await readCreditBalance(actor.orgId)), "real settlement debits once", String(before - markedUpMicros(40000)));

      // Cancelling a turn must not start a new paid call, whether it waits on consent or on the model's next step.
      const peer = await f.member(), peerWeb = await f.web(peer);
      await f.sql('UPDATE organization SET "starterCreditsEligible"=false WHERE id=$1', peer.orgId);
      await fund(f, peer.orgId, 4000000);
      const peerBefore = await readCreditBalance(peer.orgId);
      const peerHolds = () => f.sql("SELECT * FROM chat_state_cache WHERE key_prefix=$1", "aisa-credit-hold:" + peer.orgId);
      const pricey = rate(f, 500000), parked = paid.calls.length;
      const ask = await turn(peerWeb, steps([pricey]), "Look up one rate above the automatic limit");
      const consent = ask.open.find(i => i.request.kind === "approval");
      f.check(!!consent && paid.calls.slice(parked).filter(c => c.name === "batch_use").length === 0, "approval opens before any paid use");
      await bounded(ask.session.cancel(), "cancel at approval", f.signal);
      const stopped = await bounded(ask.session.nextTurn(), "cancelled approval turn", f.signal);
      f.check(stopped.status === "cancelled" && !ask.session.pendingInteractions.length, "approval turn cancelled without a pending prompt");
      f.check(paid.calls.slice(parked).filter(c => c.name === "batch_use").length, "no paid use after cancel at approval", 0);

      const cheap = rate(f, 30000), queued = paid.calls.length, held = f.gate(), first = f.models.length;
      f.script = async (_, i) => {
        if (i === first) return [{ toolName: "aisa_quote", input: { calls: [cheap] } }];
        if (i === first + 1) { await held.hold(f.signal); return [{ toolName: "aisa_run", input: { calls: [cheap] } }]; }
        return "Done.";
      };
      const sending = peerWeb.send("Quote then look up one rate " + f.key);
      try {
        await bounded(held.entered, "model step before the paid call", f.signal);
        const { sessionId } = await peerWeb.active();
        const live = f.sessions.get(sessionId) ?? f.t.target.attach(sessionId);
        f.sessions.set(sessionId, live);
        await bounded(live.cancel(), "cancel before the next paid call", f.signal);
      } finally { held.release(); }
      await sending;
      await until("no paid hold after cancel", async () => !(await peerHolds()).length, f.signal);
      f.check(paid.calls.slice(queued).filter(c => c.name === "batch_use").length, "no paid use after cancel mid-step", 0);
      f.check(String(await readCreditBalance(peer.orgId)), "no debit after either cancel", String(peerBefore));
    }, true);
  },
});
