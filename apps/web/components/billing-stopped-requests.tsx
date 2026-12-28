import Link from "next/link";
import { ExternalLink } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import type { BillingReport } from "@/lib/api/billing";
import type { BillingFormat } from "./billing-format";
import { channelName } from "./usage-parts";

/** Chat requests that stopped without credits. The reader opens their own; everyone else's are only a number. */
export function StoppedRequests({ format, continuing: { own, others } }: { format: BillingFormat; continuing: BillingReport["continuing"] }) {
  const { copy, fill } = format;
  return (
    <section aria-labelledby="billing-stopped" className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
      <h2 id="billing-stopped" className="text-sm font-medium text-muted-foreground">{copy.stoppedTitle}</h2>
      {own.length ? (
        <ul className="flex flex-col divide-y divide-divider-subtle">
          {own.map((request, index) => {
            const title = request.title || copy.stoppedUntitled;
            const link = { className: buttonVariants({ variant: "outline", size: "sm" }), "aria-label": `${copy.stoppedOpen}: ${title}` };
            return (
              <li key={index} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-[1_1_240px]">
                  <p className="text-sm font-medium break-words text-foreground">{title}</p>
                  <p className="text-2sm text-muted-foreground">
                    {channelName(request.channel, format)} · {request.state === "running" ? copy.stoppedRunning : copy.stoppedWaiting}
                  </p>
                </div>
                {!request.url ? null : request.channel === "web" ? <Link href={request.url} {...link}>{copy.stoppedOpen}</Link> : (
                  <a href={request.url} target="_blank" rel="noreferrer" {...link}>{copy.stoppedOpen}<ExternalLink aria-hidden /></a>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {others ? <p className="text-2sm text-muted-foreground">{fill(copy.stoppedOthers, { count: format.number(others) })}</p> : null}
    </section>
  );
}
