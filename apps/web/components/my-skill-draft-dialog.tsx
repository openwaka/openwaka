"use client";

import * as React from "react";
import { fetchMySkillSubmissions } from "@/lib/api/real-client";
import type { MyPendingSubmission, SkillSubmissionContent } from "@/lib/api/skill-submission-types";
import { useLocale } from "@/lib/i18n";
import { useInvalidateSkills } from "@/lib/org-data";
import { skillTitle } from "@/lib/skill-showcase";
import { SKILL_FILE } from "@/lib/skills-model";
import { PageLoadError } from "./page-header";
import { SkillReviewFile } from "./skill-viewers";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Skeleton } from "./ui/skeleton";

type Preview = { files: SkillSubmissionContent["files"] } | "gone" | "error";

/** Never reuse file content on reopen. An open draft may be replaced or decided in another window. */
export function MySkillDraftDialog({ orgId, draft, pending, error, reload, close }: {
  orgId: string; draft: MyPendingSubmission; pending: boolean; error?: Error;
  reload: () => Promise<Record<string, unknown> | undefined>; close: () => void;
}) {
  const { t, locale } = useLocale();
  const [state, setState] = React.useState<Preview>();
  const [attempt, retry] = React.useReducer(n => n + 1, 0);
  const invalidateSkills = useInvalidateSkills();
  const gone = !pending || state === "gone";

  React.useEffect(() => {
    // The admin may have published this name while the author was reading.
    if (gone && !error) void invalidateSkills(orgId, draft.name, { clearDetail: true });
  }, [gone, error, orgId, draft.name, invalidateSkills]);

  React.useEffect(() => {
    const request = new AbortController();
    async function load() {
      const { status, body } = await fetchMySkillSubmissions(orgId, draft.id, request.signal);
      if (request.signal.aborted) return;
      // A late response can contain a superseded draft. Recheck its ID before showing any file.
      const list = await reload();
      if (request.signal.aborted) return;
      const pending = Array.isArray(list?.submissions) ? list.submissions : undefined;
      if (status === 404 || (pending && !pending.some(item => item.id === draft.id))) {
        setState("gone");
      } else if (status === 200 && Array.isArray(body.files) && pending) {
        setState({ files: body.files });
      } else {
        setState("error");
      }
    }
    void load().catch(() => { if (!request.signal.aborted) setState("error"); });
    return () => request.abort();
  }, [orgId, draft.id, reload, attempt]);

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[85dvh] min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-5 sm:max-w-2xl">
      <DialogHeader className="pr-8">
        <DialogTitle className="[overflow-wrap:anywhere]">{skillTitle(draft.name, "team", locale)}</DialogTitle>
        <DialogDescription>{t("skillsMySubmissions")} · {new Date(draft.submittedAt).toLocaleDateString(locale, { dateStyle: "medium" })}</DialogDescription>
      </DialogHeader>
      {error ? <PageLoadError error={error} onRetry={() => { setState(undefined); retry(); }} />
        : gone ? <p role="status">{t("skillsMyDraftGone")}</p>
        : state === "error" ? <PageLoadError message={t("skillsMyDraftFailed")} onRetry={() => { setState(undefined); retry(); }} />
        : state ? <div className="min-h-0 space-y-3 overflow-y-auto">
          {state.files.map(file => <SkillReviewFile key={file.path} file={file} notText={t("skillsMyDraftFileUnavailable")} initial={file.path === SKILL_FILE} />)}
        </div> : <Skeleton aria-busy="true" className="h-32" />}
    </DialogContent>
  </Dialog>;
}
