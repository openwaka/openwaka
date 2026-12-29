"use client";

import * as React from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";

import { AnswerNote } from "@/components/answer-note";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { sendDocRequestAnswer } from "@/lib/api/real-client";
import { DOC_ACCESS_COPY, docAccessText, settlesDocRequest, type DocRequestAnswer } from "@waka/protocol/doc-access-copy";
import { docReaderPath } from "@/lib/doc-path";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { docRequestResource, LoadError, loadErrorText, useOrgResource } from "@/lib/org-data";
import type { DocAccessRequest } from "@waka/protocol/web-chat";

/** A teammate's request to open a Doc, in the chat of whoever may share it. The state is read again on focus, because it can be answered in Slack or Teams. */
export function DocAccessCard({ request }: { request: DocAccessRequest }) {
  const { locale, t } = useLocale();
  const copy = DOC_ACCESS_COPY[locale];
  const { data, error, reload } = useOrgResource(docRequestResource(request), { revalidateOnFocus: true });
  const [busy, setBusy] = React.useState<"allow" | "decline" | null>(null);
  const [answer, setAnswer] = React.useState<DocRequestAnswer | null>(null);
  // The Doc is gone, or this person may no longer share it.
  const missing = error instanceof LoadError && error.status === 404;

  async function decide(decision: "allow" | "decline") {
    if (busy) return;
    setBusy(decision);
    setAnswer(null);
    const { status, body } = await sendDocRequestAnswer(request, decision);
    setAnswer(status === 200 ? body.state as DocRequestAnswer : "failed");
    await reload().catch(() => undefined);
    setBusy(null);
  }

  if (!data && !missing) {
    return error
      ? <div className="mt-3 max-w-[560px]"><PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(error))) })} onRetry={reload} /></div>
      : <Skeleton className="mt-3 h-24 w-full max-w-[560px] rounded-xl" />;
  }
  const outcome = missing || !data ? answer === "forbidden" ? answer : "ended"
    // While an answer is being saved, the request reads as ended.
    : data.state !== "open" && !busy ? data.state : answer && settlesDocRequest(answer) ? answer : null;
  const open = missing ? null : (
    <Link href={docReaderPath(request.docId)} className="text-2sm leading-6 text-primary underline-offset-2 hover:underline">{copy.open}</Link>
  );
  return (
    <div data-slot="doc-access-request" data-state={outcome ?? "open"} className="mt-3 max-w-[560px] rounded-xl border border-border bg-card px-4 py-3">
      {outcome ? (
        <>
          <AnswerNote focus={answer !== null} className="text-sm leading-6 break-words">{docAccessText(outcome, data, locale)}</AnswerNote>
          {open}
        </>
      ) : (
        <>
          {data?.email ? <p className="mb-3 text-sm leading-6 break-all text-muted-foreground">{data.email}</p> : null}
          {answer ? <p role="alert" className="mb-3 text-sm leading-6 break-words">{docAccessText(answer, data, locale)}</p> : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
            <Button disabled={busy !== null} focusableWhenDisabled onClick={() => void decide("allow")}>
              {busy === "allow" ? <Loader2 className="animate-spin" /> : null}
              {copy.allow}
            </Button>
            <Button variant="outline" disabled={busy !== null} focusableWhenDisabled onClick={() => void decide("decline")}>
              {busy === "decline" ? <Loader2 className="animate-spin" /> : null}
              {copy.decline}
            </Button>
            <span className="ml-2">{open}</span>
          </div>
        </>
      )}
    </div>
  );
}
