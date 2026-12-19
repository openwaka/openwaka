import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { id } from "../user-cases/fixture";
import { api } from "../everyday/fixture";
import { subscribed } from "./billing";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Signed billing retries preserve net proration, renewal grace, spend and refund ceilings.",
  tags: ["workflows-protocol", "workflows-credit"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { org, actor, sub, fake, deliver, grants } = await subscribed(f);
      const web = await f.web(actor), now = Math.floor(Date.now() / 1000);
      const line = (price: string, amount: number) => ({ amount, pricing: { price_details: { price } },
        parent: { subscription_item_details: { subscription: sub.id } }, period: { start: now, end: now + 30 * 86400 } });
      function invoice(reason: string, data: ReturnType<typeof line>[], paid: boolean) {
        const total = data.reduce((n, l) => n + l.amount, 0);
        const row = { id: "in_" + id(), object: "invoice", customer: sub.customer, currency: "usd", created: now,
          billing_reason: reason, subtotal: total, total, amount_paid: paid ? total : 0, status: paid ? "paid" : "open",
          status_transitions: { paid_at: paid ? now : null }, lines: { data, has_more: false },
          parent: { subscription_details: { subscription: sub.id, metadata: {} } } };
        fake.invoices.set(row.id, row);
        return row;
      }
      const upgrade = invoice("subscription_update", [line("price_basic", -1001), line("price_plus", 2503)], true);
      const unit = BigInt(1000000), old = BigInt(25) * unit, full = BigInt(50) * unit;
      const net = (full * BigInt(2503 * 2000) - old * BigInt(1001 * 5000) + BigInt(5000000)) / BigInt(10000000);
      await collect(f, async (sink, flush) => {
        const paid = "evt_" + id();
        for (let i = 0; i < 2; i++) await deliver("invoice.paid", upgrade, paid, now);
        const initial = await grants(upgrade.id);
        f.check(initial.length === 1 && BigInt(initial[0].amountMicros) === net, "single signed net upgrade");
        const schedule = "sub_sched_" + id();
        fake.schedules.set(schedule, { id: schedule, status: "active", customer: sub.customer,
          phases: ["price_plus", "price_basic"].map(price => ({ items: [{ price }] })) });
        await f.sql(`UPDATE subscription SET plan='plus',"stripeScheduleId"=$1 WHERE "referenceId"=$2`, schedule, org);
        const report = await (await api(web, "billing")).json();
        f.check(report.subscription?.plan === "plus" && report.stripe?.scheduledPlan === "basic", "future downgrade displayed separately");
        const renewal = invoice("subscription_cycle", [line("price_plus", 5000)], false);
        const failure = "evt_" + id();
        await deliver("invoice.payment_failed", renewal, failure, now);
        await deliver("invoice.finalized", renewal, "evt_" + id(), now + 60);
        await deliver("invoice.payment_failed", renewal, failure, now);
        const pending = await grants(renewal.id), grace = full / BigInt(10);
        f.check(pending.length === 1 && pending[0].unpaid_grace && BigInt(pending[0].remainingMicros) === grace, "one bounded grace grant");
        f.check(pending[0]?.expiresAt?.getTime() === (now + 7 * 86400) * 1000, "seven day deadline unchanged");
        const spent = BigInt(1234567);
        await f.sql('UPDATE credit_grant SET "remainingMicros"="remainingMicros"-$1 WHERE "stripeInvoiceId"=$2', spent.toString(), renewal.id);
        const settled = { ...renewal, status: "paid", amount_paid: 5000, status_transitions: { paid_at: now + 7200 } };
        fake.invoices.set(renewal.id, settled);
        const event = "evt_" + id();
        for (let i = 0; i < 2; i++) await deliver("invoice.paid", settled, event, now + 7200);
        await deliver("invoice.payment_failed", renewal, failure, now);
        const after = await grants(renewal.id);
        f.check(after.length === 1 && !after[0].unpaid_grace && BigInt(after[0].amountMicros) === full, "paid promotion without stacking");
        f.check(BigInt(after[0]?.remainingMicros ?? 0) - (grace - spent) === full - grace, "late payment preserves spend");
        const top = { ...settled, id: "in_" + id(), parent: null, billing_reason: "manual",
          metadata: { waka_kind: "top_up", organizationId: org, amountMicros: "10000000" } };
        fake.invoices.set(top.id, top);
        await deliver("invoice.paid", top);
        for (const [label, row] of [["renewal", settled], ["top up", top]] as const) {
          if (row === top) await f.sql('UPDATE credit_grant SET "remainingMicros"=3000000 WHERE "stripeInvoiceId"=$1', row.id);
          const refund = { id: "ch_" + id(), object: "charge", customer: sub.customer, invoice: row.id, amount: 5000, amount_refunded: 2500 };
          const replay = "evt_" + id();
          for (let i = 0; i < 2; i++) await deliver("charge.refunded", refund, replay);
          await deliver("charge.refunded", { ...refund, amount_refunded: 500 });
          const actual = await grants(row.id);
          f.check(actual.length === 1 && BigInt(actual[0].remainingMicros) === (row === top ? BigInt(3000000) : full / BigInt(2)),
            label + " half refund capped by remaining and older refunds inert");
          f.check(row === top ? actual[0]?.expiresAt === null : actual[0]?.expiresAt?.getTime() === after[0]?.expiresAt?.getTime(),
            label + " expiry unchanged");
        }
        await flush();
        const retries = sink.events.filter(e => e.event === "waka_payment_failed" && e.properties.org_id === org);
        f.check(retries.length >= 2 && !!retries[0].uuid && new Set(retries.map(e => e.uuid)).size === 1, "retry identity stable");
      });
    }, true);
  },
});
