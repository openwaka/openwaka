import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { companion, id } from "../user-cases/fixture";
import { subscribed } from "./billing";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Automatic purchases serialize spend, announce price thresholds and disable cards requiring confirmation.",
  tags: ["workflows-protocol", "workflows-credit"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { tryAutoTopUp, configuredAutoTopUp } = companion<typeof import("../../lib/billing/top-ups")>("./lib/billing/top-ups.ts");
      const { setEventSink } = companion<typeof import("../../lib/event-log")>("./lib/event-log.ts");
      const team = await subscribed(f), second = await subscribed(f);
      const configure = (org: string) => f.sql(`UPDATE organization SET "autoTopUpMode"='card',
        "autoTopUpThresholdMicros"=1000000,"autoTopUpAmountMicros"=8000000,"autoTopUpMonthlyLimitMicros"=50000000 WHERE id=$1`, org);
      await configure(team.org);
      await configure(second.org);
      const { fake, sub, stripe, org, deliver, grants } = team;
      const period = sub.items.data[0].current_period_start;
      for (const created of [period - 3600, period]) {
        const invoice = "in_" + id();
        fake.invoices.set(invoice, { id: invoice, object: "invoice", status: "paid", customer: sub.customer, currency: "usd",
          created, subtotal: 3000, total: 3000, amount_paid: 3000, status_transitions: { paid_at: created },
          metadata: { waka_kind: "auto_top_up", organizationId: org, amountMicros: "24000000" } });
      }
      const pay = () => tryAutoTopUp(stripe, org);
      const payments = () => fake.topUpPayments.filter(p => p.customer === sub.customer);
      await collect(f, async (sink, flush) => {
        const race = (await Promise.all([pay(), pay()])).filter(r => r?.status === "paid");
        f.check(payments().length === 1 && race.length === 1, "one charge from concurrent triggers");
        f.check(race[0]?.status === "paid" && race[0].limitLevel === 80, "forty of fifty announces eighty percent");
        const first = payments()[0];
        f.check(first.subtotal === 1000 && first.metadata.priorSpendMicros === "30000000", "provider period and price");
        const event = "evt_" + id();
        for (let i = 0; i < 2; i++) await deliver("invoice.paid", first, event);
        const rows = await grants(first.id);
        f.check(rows.length === 1 && String(rows[0].remainingMicros) === "8000000", "replayed payment credits pack value once");
        f.check(await pay() === undefined, "above threshold no purchase");
        await f.sql('UPDATE credit_grant SET "remainingMicros"=0 WHERE "stripeInvoiceId"=$1', first.id);
        const next = await pay();
        f.check(next?.status === "paid" && next.limitLevel === 100 && payments().length === 2 &&
          payments()[1].metadata.priorSpendMicros === "40000000", "no room for next pack takes precedence");
        await f.sql('UPDATE credit_grant SET "remainingMicros"=0 WHERE "stripeInvoiceId"=$1', payments()[1].id);
        f.check(await pay() === undefined && payments().length === 2, "cap suppresses third charge");
        fake.failNextPayment(second.sub.customer, "invoice_payment_intent_requires_action");
        const before = process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
        const failures: string[] = [];
        setEventSink({ emit(record) {
          if (record.attributes.org_id === second.org && record.eventName === "billing.failed") failures.push(String(record.attributes.reason));
        }, flush: async () => {} });
        try {
          process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = sink.origin;
          const result = await tryAutoTopUp(stripe, second.org);
          f.check(result?.status === "requires_action" && result.url.startsWith(fake.origin + "/invoice/"), "eligible second team needs confirmation");
          f.check(await configuredAutoTopUp(second.org) === null && !!await configuredAutoTopUp(org), "only failing card disabled");
          f.check(failures, "operational failure signal", ["auto_top_up_failed"]);
        } finally {
          setEventSink(undefined);
          if (before === undefined) delete process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
          else process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT = before;
        }
        await flush();
        f.check(!sink.events.some(e => e.event === "waka_auto_top_up_changed"), "no admin settings event");
      });
    }, true);
  },
});
