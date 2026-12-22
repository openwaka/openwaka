import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id } from "../user-cases/fixture";
import { sealChannelSecret } from "../../../../packages/db/src/channel-secret";
import { telegram } from "../user-cases/telegram";
import type { Fields } from "../slack/assertions";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "Concurrent billing reads unlock each starter grant once for a verified team.",
  tags: ["everyday-protocol", "everyday-credit"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { db, tables } = await import("@waka/db");
      const { starterClaimSubjects, starterClaimHashes } = await import("../../../../packages/db/src/starter-claim");
      const actor = await f.member(), web = await f.web(actor), org = actor.orgId;
      await f.sql('UPDATE organization SET "starterCreditsEligible"=true WHERE id=$1', org);
      const stages = ["slack", "chat_app", "team"];
      async function balance(index: number, micros: string) {
        const pair = await Promise.all([api(web, "billing"), api(web, "billing")]);
        for (const [i, res] of pair.entries()) {
          const body = await res.json();
          f.check(res.ok && body.balanceMicros === micros && body.starter?.totalMicros === "25000000" &&
            JSON.stringify(body.starter.locked.map((s: Fields) => s.stage)) === JSON.stringify(stages.slice(index)),
            "stage " + index + " balance and locked offer " + i);
        }
        const grants = await f.sql('SELECT source FROM credit_grant WHERE "organizationId"=$1', org);
        f.check(grants.length === index + 1 && new Set(grants.map(g => g.source)).size === grants.length, "unique grants " + index);
      }
      await balance(0, "2500000");
      await f.sql(`INSERT INTO slack_connection (id,"organizationId","slackTeamId","slackTeamName","appId","botUserId","botTokenSealed","createdById","updatedAt")
        VALUES ($1,$2,$3,'Studio',$4,$5,$6,$7,now())`, id(), org, id(), id(), id(), sealChannelSecret(id()), actor.userId);
      await balance(1, "12500000");
      await telegram(f, actor);
      await balance(2, "15000000");
      await f.teammate(org);
      await balance(3, "25000000");
      const accountId = id();
      await db.insert(tables.account).values([{ id: id(), userId: actor.userId, providerId: "github", accountId },
        { id: id(), userId: actor.userId, providerId: "credential", accountId: actor.userId }]);
      const accounts = await f.sql<{ accountId: string; providerId: string }>('SELECT "accountId","providerId" FROM account WHERE "userId"=$1', actor.userId);
      for (const [email, emailVerified] of [["new@example.test", false], ["a@slack.invalid", true], ["b@whatsapp.invalid", true]] as const)
        f.check(starterClaimSubjects({ email, emailVerified, accounts }), "only linked OAuth subject " + email.split("@")[1], ["oauth:github:" + accountId]);
      const real = { accounts, email: " Person@Example.test ", emailVerified: true };
      f.check(starterClaimSubjects(real), "canonical verified subjects", ["email:person@example.test", "oauth:github:" + accountId]);
      const current = id(), old = id();
      const env = (key: string, previous = "") => ({ NODE_ENV: "test" as const, WAKA_STARTER_CLAIM_SECRET: key, WAKA_STARTER_CLAIM_PREVIOUS_SECRET: previous });
      const rotated = starterClaimHashes(real, env(current, old));
      f.check(rotated.primaryHashes, "writes only primary identities", starterClaimHashes(real, env(current)).primaryHashes);
      f.check(rotated.lookupHashes, "lookup includes previous identities", [...rotated.primaryHashes, ...starterClaimHashes(real, env(old)).primaryHashes]);
    }, true);
  },
});
