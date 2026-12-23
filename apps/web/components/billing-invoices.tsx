"use client";

import { useState } from "react";
import { cn } from "cn";

import type { BillingReport } from "@/lib/api/billing";
import { fetchOrgBilling } from "@/lib/api/real-client";
import { moneyFormatter, type StripeBilling } from "@/lib/billing-model";
import type { BillingFormat } from "./billing-format";
import { Button } from "./ui/button";

type Invoice = StripeBilling["invoices"][number];

/** The team's Stripe invoices in credits and money, each with its PDF; an unpaid one links to its hosted page. */
export function BillingInvoices({ orgId, format, data }: { orgId: string; format: BillingFormat; data: StripeBilling }) {
  const { copy, fill } = format;
  const [more, setMore] = useState<{ invoices: Invoice[]; cursor: string | null; after: string | null }>({ invoices: [], cursor: null, after: null });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // A reload of the first page starts the list over.
  const extra = more.after === data.invoiceNextCursor ? more : { invoices: [], cursor: data.invoiceNextCursor, after: data.invoiceNextCursor };
  const invoices = [...data.invoices, ...extra.invoices];
  const cursor = extra.invoices.length ? extra.cursor : data.invoiceNextCursor;

  async function loadMore() {
    if (!cursor) return;
    setLoading(true);
    setFailed(false);
    const { status, body } = await fetchOrgBilling(orgId, cursor);
    setLoading(false);
    const page = (body as unknown as BillingReport).stripe;
    if (status !== 200 || !page) {
      setFailed(true);
      return;
    }
    setMore({ invoices: [...extra.invoices, ...page.invoices], cursor: page.invoiceNextCursor, after: data.invoiceNextCursor });
  }

  const kind: Record<string, string> = { plan: copy.kindPlan, plan_change: copy.kindPlanChange, top_up: copy.kindTopUp, auto_top_up: copy.kindAutoTopUp };
  return (
    <section aria-labelledby="billing-invoices" className="flex flex-col gap-3">
      <h2 id="billing-invoices" className="text-lg font-semibold">{copy.invoices}</h2>
      <ul className="overflow-hidden rounded-xl border border-border bg-card">
        {invoices.map((invoice, index) => {
          const open = invoice.status === "open" || invoice.status === "uncollectible";
          const credits = BigInt(invoice.valueMicros) > BigInt(0)
            ? fill(invoice.kind === "plan_change" ? copy.invoiceAddedCredits : copy.invoiceCredits, { credits: format.credits(invoice.valueMicros) })
            : null;
          return (
            <li
              key={invoice.id}
              className={cn(
                "grid min-h-[52px] grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 gap-y-0.5 px-4 py-2 text-sm sm:grid-cols-[130px_minmax(0,1fr)_100px_80px_76px] sm:px-5",
                index > 0 && "border-t border-border",
              )}
            >
              <span className="text-foreground/80">{format.date(invoice.date)}</span>
              <span className="order-last col-span-3 min-w-0 truncate text-2sm sm:order-none sm:col-span-1 sm:text-sm">
                {kind[invoice.kind] ?? invoice.kind}{credits ? <span className="text-subtle-foreground"> · {credits}</span> : null}
              </span>
              <span className="text-right tabular-nums">{moneyFormatter(format.locale, invoice.currency)(invoice.amountMinor, true)}</span>
              <span className={cn("hidden text-2sm sm:block", invoice.status === "paid" ? "text-success" : open ? "text-destructive" : "text-muted-foreground")}>
                {invoice.status === "paid" ? copy.paid : open ? copy.unpaid : copy.void}
              </span>
              <span className="flex justify-end gap-3 text-2sm font-medium text-foreground">
                {open && invoice.invoiceUrl ? (
                  <a href={invoice.invoiceUrl} aria-label={fill(copy.payInvoiceLabel, { date: format.date(invoice.date) })} className="underline-offset-[3px] hover:underline">
                    {copy.payInvoice}
                  </a>
                ) : null}
                {invoice.pdfUrl ? (
                  <a href={invoice.pdfUrl} aria-label={fill(copy.pdfLabel, { date: format.date(invoice.date) })} className="underline-offset-[3px] hover:underline">
                    {copy.pdf}
                  </a>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {cursor ? (
        <Button variant="outline" className="self-start" disabled={loading} onClick={() => void loadMore()}>{copy.showMore}</Button>
      ) : null}
      {failed ? <p role="alert" className="text-2sm text-destructive">{copy.showMoreError}</p> : null}
    </section>
  );
}
