import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id, type Web } from "../user-cases/fixture";
import { fund } from "../user-cases/shared";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "Billing keeps balance reads private and validates automatic top-ups and credit requests.",
  tags: ["everyday-protocol", "everyday-credit"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { stripe, email } = f.setup.userCases;
      if (!stripe) throw new Error("Missing local Stripe");
      const actor = await f.member(), org = actor.orgId, web = await f.web(actor);
      const admin = await f.web(await f.teammate(org, "admin")), sub = stripe.seedSubscription();
      await f.sql('UPDATE organization SET "starterCreditsEligible"=false,"stripeCustomerId"=$1 WHERE id=$2', sub.customer, org);
      await f.sql(`INSERT INTO subscription (id,plan,"referenceId","stripeCustomerId","stripeSubscriptionId",status,"periodStart","periodEnd","updatedAt")
        VALUES ($1,'basic',$2,$3,$4,'active',now(),now()+interval '30 days',now())`, id(), org, sub.customer, sub.id);
      await fund(f, org, 20000000);
      const before = stripe.requests;
      const balance = await api(web, "billing", "GET", undefined, {}, "?view=balance");
      f.check(balance.headers.get("cache-control") === "private, no-store" && stripe.requests === before, "private balance without Stripe");
      f.check(await balance.json(), "balance only", { balanceMicros: "20000000" });
      const member = await (await api(web, "billing")).json();
      f.check(member.subscription?.status === "active" && !member.grants && !member.stripe && !member.starter, "member excludes grants and report");
      f.check((await api(admin, "billing", "GET", undefined, {}, "?invoiceAfter=bad")).status, "bad admin cursor", 400);
      const report = await (await api(admin, "billing")).json();
      f.check(report.grants?.length === 1 && !!report.stripe && stripe.requests > before, "admin report via local Stripe");
      const path = "billing/auto-top-up";
      const valid = { mode: "card", thresholdMicros: "1000000", amountMicros: "10000000", periodLimitMicros: "12500000" };
      for (const [overrides, error] of [[{ periodLimitMicros: "12500001" }, "invalid_auto_top_up_settings"],
        [{ thresholdMicros: "10000000" }, "threshold_at_least_pack"], [{ periodLimitMicros: "12490000" }, "monthly_limit_below_pack"],
        [{ amountMicros: "1234567" }, "invalid_auto_top_up_settings"]] as const) {
        const result = await api(admin, path, "PUT", { ...valid, ...overrides });
        f.check(result.status === 400 && (await result.json()).error === error, error + " " + Object.keys(overrides)[0]);
      }
      const amount = async () => (await f.sql('SELECT "autoTopUpAmountMicros" AS amount FROM organization WHERE id=$1', org))[0].amount;
      f.check((await api(admin, path, "PUT", valid)).ok && String(await amount()) === valid.amountMicros, "valid pack persisted");
      f.check((await api(web, path, "PUT", { off: true })).status, "member cannot disable", 403);
      f.check((await api(admin, path, "PUT", { off: true })).ok && await amount() === null && !stripe.topUpPayments.length, "off with no payment");
      const request = (member: Web) => api(member, "billing/credit-request", "POST", {});
      const start = email.cursor(), address = admin.actor.userId + "@example.test";
      f.check((await request(web)).ok && email.cursor() === start + 1 && email.messages.at(-1)?.to === address, "admin receives credit request");
      f.check((await request(web)).status === 429 && email.cursor() === start + 1, "ten-minute cooldown");
      const peer = await f.web(await f.teammate(org));
      email.rejected.add(address);
      try { f.check((await request(peer)).status, "failed delivery reported", 502); }
      finally { email.rejected.delete(address); }
      f.check((await request(peer)).ok && email.cursor() === start + 2, "failed delivery leaves retry available");
    }, true);
  },
});
