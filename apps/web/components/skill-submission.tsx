"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Download, Loader2 } from "lucide-react";
import { cn } from "cn";

import { formatDocTime } from "@/components/docs-ui";
import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { CodeBody } from "@/components/skill-viewers";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { skillSubmissionExportUrl } from "@/lib/api/real-client";
import type { SkillSubmissionContent, SkillSubmissionDetail } from "@/lib/api/skill-submission-types";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { loadErrorText, orgResources, useInvalidateSkillSubmission, useOrgResource } from "@/lib/org-data";
import { hidesText, personalDataLine, RETURN_REASON_MAX, SKILL_REVIEW_COPY, skillOutcome, skillSubmissionPath, submitterName } from "@/lib/skill-review-copy";
import { formatBytes, SKILL_FILE } from "@/lib/skills-model";
import { skillHref } from "@/lib/use-skills";

/** A member's skill draft for an admin to publish or return, as a card in web chat and as a page under Skills. */

type Decision = { action: "publish"; revision: string } | { action: "return"; reason: string };

function useSubmission(orgId: string | null | undefined, id: string) {
  const { locale, t } = useLocale();
  const copy = SKILL_REVIEW_COPY[locale];
  const { data, error, reload } = useOrgResource(orgId ? orgResources.skillSubmission(orgId, id) : null, { revalidateOnFocus: true });
  const invalidate = useInvalidateSkillSubmission();
  const [busy, setBusy] = React.useState<Decision["action"] | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const submission = data as SkillSubmissionDetail | undefined;

  async function decide(decision: Decision) {
    if (!orgId || !submission || busy) return false;
    setBusy(decision.action);
    setProblem(null);
    // The agent decides: only it can write the answer into the member's chat.
    const code = await fetch("/eve/v1/skill-review", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...decision }),
    }).then(async res => res.ok ? null : String((await res.json().catch(() => null))?.error ?? "failed"), () => "failed");
    await invalidate(orgId, submission).catch(() => undefined);
    setBusy(null);
    // The card itself says who decided first.
    if (code && code !== "already_decided") setProblem(code === "skill_changed" ? copy.changed : code === "forbidden" ? copy.adminOnly : copy.failed);
    return !code;
  }
  return { submission, loadError: error ? t("syncError", { error: t(errorCopyKey(loadErrorText(error))) }) : null, reload, busy, problem, decide, copy, locale };
}
type Review = ReturnType<typeof useSubmission>;

export function SkillSubmissionCard({ orgId, id }: { orgId?: string | null; id: string }) {
  const review = useSubmission(orgId, id);
  const { submission, loadError, copy, locale } = review;
  if (loadError) return <div className="mt-3 max-w-[640px]"><PageLoadError message={loadError} onRetry={review.reload} /></div>;
  if (!submission) return <Skeleton className="mt-3 h-40 w-full max-w-[640px] rounded-xl" />;
  return (
    <div data-slot="skill-submission" data-status={submission.status} className="mt-3 max-w-[640px] rounded-xl border border-border bg-card">
      <div className="flex items-start justify-between gap-3 px-4 py-3">
        <p className="min-w-0 font-mono text-sm leading-6 font-semibold break-all">{submission.name}</p>
        {submission.content ? (
          <Link href={skillSubmissionPath(submission)} className="shrink-0 text-2sm leading-6 text-primary underline-offset-2 hover:underline">{copy.open}</Link>
        ) : null}
      </div>
      <div className="border-t border-border px-4 py-3">
        <p className="text-sm leading-6 break-words">{submission.description}</p>
        {submission.content ? <DraftBody content={submission.content} name={submission.name} review={review} className="mt-3 max-h-[60vh] overflow-y-auto" /> : null}
        <Outcome submission={submission} locale={locale} />
        {submission.status === "pending" ? <div className="mt-4"><Actions review={review} /></div> : null}
      </div>
    </div>
  );
}

export function SkillSubmissionView({ id, name }: { id: string; name: string }) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const review = useSubmission(orgId, id);
  const { submission, loadError, copy, locale } = review;
  return (
    <div className="flex min-h-[calc(100svh-3rem)] min-w-0 flex-col bg-card md:min-h-svh">
      <div className="sticky top-12 z-10 border-b border-border bg-card px-4 py-2 md:top-0 md:pr-5 md:pl-8">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <nav aria-label={t("skillsBreadcrumb")} className="min-w-0 text-sm text-muted-foreground">
            <ol className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <li>{copy.waiting}</li>
              <li aria-hidden className="text-subtle-foreground">/</li>
              <li aria-current="page" className="font-medium break-all text-foreground">{submission?.name ?? name}</li>
            </ol>
          </nav>
          {submission?.content && orgId ? (
            <a href={skillSubmissionExportUrl(orgId, id)} download={`${submission.name}.zip`} className={cn(buttonVariants({ variant: "ghost" }), "gap-2 px-3 text-foreground/80")}>
              <Download className="size-4" />
              {t("skillsDownloadZip")}
            </a>
          ) : null}
        </div>
        {submission?.status === "pending" ? <div className="pt-1 pb-1.5"><Actions review={review} /></div> : null}
      </div>
      <div className="mx-auto w-full max-w-[1040px] px-4 pt-6 pb-12 md:px-10 md:pt-8">
        {loadError ? <PageLoadError message={loadError} onRetry={review.reload} /> : !submission ? (
          <div aria-busy="true" className="space-y-4">
            <Skeleton className="h-7 w-72" />
            <Skeleton className="h-4 w-96 max-w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <>
            <h1 className="text-2.5xl leading-[1.25] font-semibold tracking-[-0.02em] break-words">{submission.name}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{submitterName(submission, locale)} · {formatDocTime(submission.submittedAt, locale, false)}</p>
            <p className="mt-4 text-md leading-[1.7] break-words">{submission.description}</p>
            <Outcome submission={submission} locale={locale} />
            {submission.status === "published" ? (
              <Link href={skillHref(submission.name)} className={cn(buttonVariants({ variant: "outline" }), "mt-4")}>{copy.open}</Link>
            ) : null}
            {submission.content ? <DraftBody content={submission.content} name={submission.name} review={review} open className="mt-6" /> : null}
          </>
        )}
      </div>
    </div>
  );
}

function Outcome({ submission, locale }: { submission: SkillSubmissionDetail; locale: Review["locale"] }) {
  const outcome = skillOutcome(submission, locale);
  if (!outcome) return null;
  return (
    <div data-slot="skill-submission-outcome" className="mt-3 text-sm leading-6">
      <p className={cn("font-medium", submission.status === "published" ? "text-success" : "text-foreground")}>{outcome}</p>
      {submission.returnReason ? <p className="break-words whitespace-pre-wrap text-muted-foreground">{submission.returnReason}</p> : null}
    </div>
  );
}

/** Publish, and Return with its reason. */
function Actions({ review }: { review: Review }) {
  const { t } = useLocale();
  const { submission, busy, problem, decide, copy, locale } = review;
  const [reason, setReason] = React.useState<string | null>(null);
  const reasonId = React.useId();
  if (!submission) return null;
  const { content } = submission;
  if (reason !== null) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (reason.trim()) void decide({ action: "return", reason });
        }}
      >
        <label htmlFor={reasonId} className="text-sm font-medium">{copy.reason}</label>
        <Textarea id={reasonId} autoFocus required maxLength={RETURN_REASON_MAX} value={reason} disabled={busy !== null} onChange={(event) => setReason(event.target.value)} className="mt-1.5 max-h-48" />
        {problem ? <p role="alert" className="mt-2 text-2sm text-destructive">{problem}</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="submit" disabled={!reason.trim() || busy !== null}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {copy.sendBack(submitterName(submission, locale))}
          </Button>
          <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setReason(null)}>{t("cancel")}</Button>
        </div>
      </form>
    );
  }
  return (
    <>
      {problem ? <p role="alert" className="mb-3 text-2sm text-destructive">{problem}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!content || busy !== null} onClick={() => content && void decide({ action: "publish", revision: content.revision })}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          {content?.changes ? copy.replace : copy.publish}
        </Button>
        <Button variant="outline" disabled={busy !== null} onClick={() => setReason("")}>{copy.return}</Button>
      </div>
    </>
  );
}

/** Everything that would be published. Text a rendered page would leave out is shown as source. `open` is the Skills page, which has the ZIP. */
function DraftBody({ content, name, review: { copy, locale }, open = false, className }: { content: SkillSubmissionContent; name: string; review: Review; open?: boolean; className?: string }) {
  const { t } = useLocale();
  const { instructions, personalData, changes, connectors } = content;
  return (
    // Long content scrolls. Without shrink-0 a file row would be squeezed out of sight instead.
    <div className={cn("flex flex-col gap-5 [&>*]:shrink-0", className)}>
      {personalData.length ? (
        <Section title={copy.personal}>
          <ul className="max-h-40 overflow-y-auto text-sm leading-6 break-words">
            {personalData.map((item, index) => <li key={index}>{personalDataLine(item, locale)}</li>)}
          </ul>
        </Section>
      ) : null}
      {connectors.length ? <p className="text-sm leading-6">{t("skillsConnectorList", { fields: connectors.join(", ") })}</p> : null}
      {changes ? (
        <Section title={copy.changes}>
          <p className="mb-2 text-sm leading-6">{copy.replaces(name)}</p>
          <div className="max-h-96 overflow-auto rounded-lg border border-border py-2 font-mono text-2sm leading-[22px]">
            {changes.map(({ path, change, lines }) => (
              <div key={path} className="px-3 py-1">
                <p className="font-semibold break-all">{change === "changed" ? path : `${path} · ${copy[change]}`}</p>
                {lines.map((line, index) => (
                  <p key={index} className={cn("break-words whitespace-pre-wrap", line.startsWith("+") ? "text-success" : "text-destructive")}>{line}</p>
                ))}
              </div>
            ))}
          </div>
        </Section>
      ) : null}
      <Section title={copy.content}>
        {hidesText(instructions) ? <Source path={SKILL_FILE} text={instructions} /> : <Markdown source={instructions} variant={open ? "document" : "default"} className="[&>:first-child]:mt-0" />}
      </Section>
      {content.files.filter((file) => file.path !== SKILL_FILE).map((file) => <DraftFile key={file.path} file={file} notText={open ? t("skillsDraftFileNotText") : copy.notText} initial={open} />)}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-1.5 text-2sm font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

const Source = ({ path, text }: { path: string; text: string }) => (
  <div className="overflow-hidden rounded-lg border border-border"><CodeBody path={path} text={text} wrap /></div>
);

function DraftFile({ file, notText, initial }: { file: SkillSubmissionContent["files"][number]; notText: string; initial: boolean }) {
  const [open, setOpen] = React.useState(initial && file.text !== null);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-2sm outline-none hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11"
      >
        <Chevron aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 font-mono break-all">{file.path}</span>
        <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{formatBytes(file.size)}</span>
      </button>
      {open ? <div className="border-t border-border">{file.text === null ? <p className="px-3 py-2 text-sm text-muted-foreground">{notText}</p> : <CodeBody path={file.path} text={file.text} wrap />}</div> : null}
    </div>
  );
}
