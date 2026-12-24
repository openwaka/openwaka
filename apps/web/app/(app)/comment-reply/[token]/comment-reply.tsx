"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { WakaMark } from "@/components/waka-mark";
import { sendJson } from "@/lib/api/real-client";
import { useLocale } from "@/lib/i18n";

type Draft = { fileName: string; link: string | null; text: string };
type Result = "posted" | "discarded" | "unavailable" | "unknown";
const RESULT = {
  posted: "commentReplyPosted", discarded: "commentReplyDiscarded", unavailable: "commentReplyUnavailable", unknown: "commentReplyUnknown",
} as const;

export function CommentReply({ token }: { token: string }) {
  const { t } = useLocale();
  const url = "/api/comment-reply/" + encodeURIComponent(token);
  const [draft, setDraft] = useState<Draft>();
  const [status, setStatus] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    let cancelled = false;
    void sendJson(url, "GET").then(({ status, body }) => {
      if (cancelled) return;
      if (status === 200) setDraft(body as Draft);
      setStatus(status);
    });
    return () => { cancelled = true; };
  }, [url]);
  async function decide(decision: "post" | "discard") {
    if (saving) return;
    setSaving(true);
    const { status } = await sendJson(url, "POST", { decision });
    setSaving(false);
    if (status === 401 || status === 410) setStatus(status);
    else setResult(status === 200 ? decision === "post" ? "posted" : "discarded" : status === 409 ? "unavailable" : "unknown");
  }
  const file = draft?.link && <a className={buttonVariants({ variant: "outline" })} href={draft.link} target="_blank" rel="noreferrer">{t("commentReplyOpenFile")}</a>;
  return <main className="mx-auto grid min-h-dvh max-w-lg content-center gap-5 px-5 py-10 text-sm">
    <WakaMark className="size-9" />
    {status === undefined ? <Skeleton className="h-56" /> :
      status === 401 ? <Link className={buttonVariants()} href={`/login?next=${encodeURIComponent("/comment-reply/" + token)}`}>{t("connectSignInToContinue")}</Link> :
      status === 410 || !draft ? <h1 className="text-lg font-semibold">{t(status === 410 ? "apiExpired" : "connectorLoadError")}</h1> :
      result ? <div role="status" className="grid justify-items-start gap-5">
        <h1 className="text-lg font-semibold">{t(RESULT[result])}</h1>
        {file}
      </div> :
      <>
        <h1 className="text-lg font-semibold break-words">{t("commentReplyTitle", { name: draft.fileName })}</h1>
        <p className="max-h-96 overflow-y-auto rounded-xl border border-border bg-card p-4 break-words whitespace-pre-wrap">{draft.text}</p>
        <p>{t("commentReplyWarning")}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={saving} onClick={() => void decide("post")}>{t("commentReplyPost")}</Button>
          <Button type="button" variant="outline" disabled={saving} onClick={() => void decide("discard")}>{t("commentReplyDiscard")}</Button>
          {file}
        </div>
      </>}
  </main>;
}
