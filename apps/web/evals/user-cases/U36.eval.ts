import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id, protocol, webSession } from "./fixture";
import { fund } from "./shared";

export default defineEval<typeof config>({
  description: "Exhaustion, lease ownership and simultaneous credit holds.",
  tags: ["user-cases-protocol", "user-cases-credit"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { default: hook } = await import("../../agent/hooks/credits");
      const { acquireOrRenewLowBalanceLease: acquire, releaseLowBalanceLease: release,
        reserveAisaCredits: reserve, releaseAisaCredits: drop } = await import("../../agent/lib/turn-credits");
      const zero = await f.member(), low = await f.member(), high = await f.member();
      const cancelled: string[] = [];
      await hook.events["turn.started"]!({ type: "turn.started", data: { turnId: id(), cause: {} } } as never,
        { session: await webSession(zero), cancel: (why: string) => cancelled.push(why) } as never);
      f.check(cancelled.length === 1 && f.models.length === 0, "empty balance cancelled before inference");
      await fund(f, low.orgId, 500000);
      await fund(f, high.orgId, 1000000);
      const pair = [1, 2].map(() => ({ orgId: low.orgId, sessionId: id(), turnId: id() }));
      const statuses = (await Promise.all(pair.map(acquire))).map(r => r.status);
      f.check([...statuses].sort(), "one lease holder", ["acquired", "busy"]);
      const a = pair[statuses.indexOf("acquired")], b = pair[statuses.indexOf("busy")];
      try {
        f.check((await acquire(a)).status, "owner renews", "acquired");
        await release(b);
        f.check((await acquire(b)).status, "wrong token cannot release", "busy");
        await f.sql("UPDATE chat_state_locks SET expires_at=now()-interval '1 second' WHERE thread_id=$1", low.orgId);
        f.check((await acquire(b)).status, "expired lease transfers", "acquired");
        await release(a);
        f.check((await acquire(a)).status, "old release cannot evict successor", "busy");
      } finally { await Promise.all(pair.map(release)); }
      f.check((await acquire({ ...a, orgId: high.orgId })).status, "larger balance needs no lease", "not_needed");
      const holds = pair.map(p => ({ orgId: high.orgId, holdId: p.sessionId, micros: BigInt(700000) }));
      try {
        const results = await Promise.all(holds.map(reserve));
        f.check(results.filter(r => r.ok).length, "one concurrent hold", 1);
        const win = results.findIndex(r => r.ok), lose = 1 - win;
        f.check(String(results[lose].held), "loser sees committed reservation", "700000");
        f.check((await reserve(holds[win])).ok && String((await reserve(holds[lose])).held) === "700000", "same hold does not accumulate");
        await drop(holds[win]);
        f.check((await reserve(holds[lose])).ok, "released credits available");
      } finally { await Promise.all(holds.map(drop)); }
      f.check((await f.sql("SELECT 1 FROM chat_state_cache WHERE key_prefix=$1 UNION ALL SELECT 1 FROM chat_state_locks WHERE thread_id=$2",
        "aisa-credit-hold:" + high.orgId, low.orgId)).length, "no residual lease or reservation", 0);
    }, true);
  },
});
