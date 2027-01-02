"use client";

import * as React from "react";
import Link from "next/link";
import { APPROVAL_COPY } from "@waka/protocol/approval-copy";
import { splitDetails } from "@waka/protocol/approval-details";
import { batchCopy } from "@waka/protocol/batch-selection";
import { offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";

import { ChatApprovalCard } from "@/components/chat-approval-choices";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { answerEmailApproval, readEmailApproval, type EmailApproval } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";

/** The card's lines, then anything that did not fit on it. How to answer in the email itself is left out. */
function promptLines({ prompt, batchSize, locale }: EmailApproval) {
  const { card, details } = splitDetails(prompt);
  const [heading = "", ...lines] = card.split("\n").map((line) => line.trim()).filter(Boolean);
  if (batchSize ? lines.at(-1) === batchCopy(heading, locale).hint : offeredAlwaysApprove(card)) lines.pop();
  return { heading, details: [...lines, ...details.flatMap((text) => text.split("\n")).filter((line) => line.trim())] };
}

/** The page behind "Review online" in an approval email. Only the person Waka asked can read or answer it. */
export function EmailApprovalView({ token }: { token: string }) {
  const { t } = useLocale();
  const [approval, setApproval] = React.useState<EmailApproval>();
  /** The answer given on this page. A request that was over before shows only how it ended. */
  const [answered, setAnswered] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const [retry, setRetry] = React.useState<"approve" | "deny">();
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(() => readEmailApproval(token).then(({ status, body }) => {
    if (status === 200) setApproval(body);
    setError(status === 200 ? null : body.error ?? { status });
    return status === 200 ? body : null;
  }), [token]);
  React.useEffect(() => { void load(); }, [load]);

  async function answer(optionId: "approve" | "deny") {
    setBusy(true);
    setError(null);
    setRetry(undefined);
    const { status, body } = await answerEmailApproval(token, optionId);
    if (status === 200) {
      setApproval((current) => current && { ...current, status: "settled", outcome: String(body.outcome) });
      setAnswered(true);
    } else if ((await load())?.status === "pending") {
      // Another answer can win, and one that timed out can still arrive. Only an open request leaves something to report.
      setRetry(optionId);
    }
    setBusy(false);
  }

  return (
    <div className="mx-auto w-full max-w-[640px] space-y-6">
      <PageHeader title={t("emailApprovalTitle")} />
      {error === "not_found" ? (
        <p role="alert" className="text-sm text-muted-foreground">{t("emailApprovalMissing")}</p>
      ) : (
        <>
          {error ? <PageLoadError message={t(errorCopyKey(error))} onRetry={() => void load()} /> : null}
          {retry ? <PageLoadError message={t(retry === "approve" ? "emailApprovalRetryApprove" : "emailApprovalRetryDeny")}
            onRetry={() => void answer(retry)} /> : null}
          {approval ? <EmailApprovalCard approval={approval} answered={answered} busy={busy} onAnswer={(optionId) => void answer(optionId)} />
            : error ? null : <Skeleton className="h-40 max-w-[520px] rounded-xl" />}
        </>
      )}
      <Link href="/activity" className="inline-block text-sm font-medium text-primary hover:underline">{t("emailApprovalActivity")}</Link>
    </div>
  );
}

/** Exported for tests. */
export function EmailApprovalCard({ approval, answered, busy, onAnswer }: {
  approval: EmailApproval; answered: boolean; busy: boolean; onAnswer: (optionId: "approve" | "deny") => void;
}) {
  const { t, locale } = useLocale();
  const { status, outcome, batchSize, options, prompt } = approval;
  const copy = APPROVAL_COPY[locale];
  // At a usage limit the second choice stops a request that already did some work. An email from before can have the former name.
  const usageLimit = prompt.replace("Waka", "Setall") === APPROVAL_COPY[approval.locale].usageLimitPrompt;
  const labels = { approve: batchSize ? t("emailApprovalApproveAll", { count: batchSize }) : copy.approve, deny: usageLimit ? copy.stop : copy.deny };
  const choices = (["approve", "deny"] as const).filter((id) => options.some((option) => option.id === id));
  const open = status === "pending";
  const denied = outcome === "denied";
  return (
    <div className="space-y-4">
      <ChatApprovalCard {...promptLines(approval)} className="mt-0" readOnly={!open} disabled={busy} paused={busy} groupLabel={t("emailApprovalTitle")}
        options={choices.map((id, i) => ({ index: i + 1, label: labels[id], tone: id === "approve" ? "primary" : "default" }))}
        onSelect={({ index }) => onAnswer(choices[index - 1]!)} />
      {open ? batchSize ? <p className="max-w-[520px] text-2sm text-muted-foreground">{t("emailApprovalBatchHint")}</p> : null : (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {answered && !(denied && usageLimit) ? t(denied ? "emailApprovalDenied" : "emailApprovalApproved") : (
            <Badge variant={outcome === "approved" ? "success" : denied ? "destructive" : "secondary"}>
              {denied && usageLimit ? copy.stopped
                : t(outcome === "approved" ? "activityApproved" : denied ? "activityDenied" : outcome === "withdrawn" ? "activityWithdrawn" : "activityExpired")}
            </Badge>
          )}
        </div>
      )}
    </div>
  );
}
