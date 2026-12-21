import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { whatsapp } from "../user-cases/whatsapp";
import { api } from "../everyday/fixture";
import { until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "An ordinary signed message renews proof after a business number rotation.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { whatsappBindingView, whatsappCurrentNumber } = await import("@waka/db");
      const { listMemberChatApps } = await import("../../lib/api/team-api");
      const wa = await whatsapp(f), { memberId, orgId, userId } = wa.actor, web = await f.web(wa.actor);
      const current = whatsappCurrentNumber()!;
      const state = async () => (await f.sql(`SELECT "teamNumber","waUserId","boundAt","codeHash",xmin::text AS revision
        FROM whatsapp_binding WHERE "memberId"=$1`, memberId))[0];
      const check = async (label: string, linked: boolean) => {
        const view = await whatsappBindingView(memberId, current);
        const team = await listMemberChatApps({ organizationId: orgId, userId });
        const progress = await (await api(web, "setup")).json();
        f.check(view.linked === linked && !view.pendingUntil, label + " binding");
        f.check(team.members.length === 1 && team.members[0].whatsapp === linked, label + " team");
        f.check(progress.linked.includes("whatsapp") === linked, label + " setup");
      };
      await f.sql('UPDATE whatsapp_binding SET "teamNumber"=$2 WHERE "memberId"=$1', memberId, "15550001111");
      const original = await state();
      await check("old proof", false);
      f.script = () => "Received.";
      for (let i = 1; i <= 2; i++) {
        f.check(await wa.send("Check status " + f.key + " " + i), "signed message " + i, 200);
        await until("ordinary reply", () => wa.replies().filter(r => r.includes("Received")).length >= i, f.signal);
        const row = await state();
        f.check(row.teamNumber === current && row.waUserId === wa.sender && String(row.boundAt) === String(original.boundAt) &&
          row.codeHash === null, "same member without new code " + i);
        f.check((row.revision !== original.revision) === (i === 1), "one write " + i);
        original.revision = row.revision;
      }
      await check("renewed proof", true);
    });
  },
});
