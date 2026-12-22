import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, id, protocol } from "./fixture";
import { memory, room } from "./shared";
import { refused } from "./tools";

export default defineEval<typeof config>({
  description: "Shared-room memory mutations and no-op receipts recheck current permission.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { memoryGrant } = await import("../../agent/lib/memory-scope");
      const { slack, guest, channel, revoke } = await room(f);
      const session = guest("priya");
      const team = await memory(f, session, "organization"), local = await memory(f, session, "channel");
      const privateText = id(), other = id();
      await slack.memory("personal", privateText);
      const foreign = [slack.org, "slack", slack.team, slack.rooms.private];
      await slack.memory("channel", other, slack.alice.member, foreign);
      f.check(team.grant.scope, "team scope", [slack.org]);
      f.check(local.grant.scope, "current room only", [slack.org, "slack", slack.team, channel]);
      f.check(!await memoryGrant("personal", session.auth, f.signal, true), "no private memory");
      const docs = [team, local], values = [id(), id()];
      for (const [i, doc] of docs.entries()) await doc.save(values[i]);
      const snapshots = await Promise.all(docs.map(d => d.read()));
      await revoke();
      for (const [i, doc] of docs.entries()) {
        const slot = i ? "channel" : "organization";
        f.check(snapshots[i]?.content.split(values[i]).length === 2 && !contains(snapshots[i], other) &&
          !contains(snapshots[i], privateText), slot + " single authorized addition");
        f.check(await refused(() => doc.save(id()), /permission.*expired/), slot + " mutation denied");
        f.check(await refused(() => doc.save(values[i]), /permission.*expired/), slot + " duplicate receipt denied");
        f.check(await doc.read(), slot + " bytes and version unchanged", snapshots[i]);
        f.check(!await memoryGrant(slot, guest("priya").auth, f.signal, true), slot + " no new grant");
      }
      f.check(contains(await slack.memory("personal"), privateText) && contains(await slack.memory("channel", undefined, slack.alice.member, foreign), other),
        "unrelated backing documents untouched");
    });
  },
});
