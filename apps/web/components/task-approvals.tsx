"use client";

import * as React from "react";
import { toast } from "sonner";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { revokeTaskApproval } from "@/lib/api/real-client";
import type { TaskApproval } from "@/lib/api/task-approvals";
import { useLocale } from "@/lib/i18n";
import { shortDay } from "@/lib/locale";
import { orgResources, useOrgResource } from "@/lib/org-data";
import type { ReminderItem } from "@/lib/state";

/** What this task's runs do without asking. Nothing is shown while a task has no approvals, which is almost always. */
export function TaskApprovals({ organizationId, item }: { organizationId: string; item: ReminderItem }) {
  const { t, locale } = useLocale();
  const { data, error, reload } = useOrgResource(orgResources.taskApprovals(organizationId, item.id));
  // The dialog keeps its text while it closes.
  const [target, setTarget] = React.useState<TaskApproval | null>(null);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  // An edit of the task can end approvals, and the server words each step in the chosen language.
  const seen = React.useRef({ item, locale });
  React.useEffect(() => {
    if (seen.current.item === item && seen.current.locale === locale) return;
    seen.current = { item, locale };
    void reload();
  }, [item, locale, reload]);

  const approvals = (data?.approvals ?? []) as TaskApproval[];
  if (error && !data) {
    return <div className="mt-6"><PageLoadError message={t("taskApprovalsLoadFailed")} onRetry={() => void reload()} /></div>;
  }
  if (!approvals.length) return null;

  const revoke = async (approval: TaskApproval) => {
    setBusy(true);
    const result = await revokeTaskApproval(organizationId, item.id, approval.id);
    await reload();
    if (result.status === 200) toast.success(t("taskApprovalsRevoked"));
    // It ended or was replaced since the page loaded. The new list shows what is left.
    else toast.error(t(result.status === 404 ? "taskApprovalsChanged" : "taskApprovalsRevokeFailed"));
    setBusy(false);
  };

  return (
    <section aria-labelledby="task-approvals" className="mt-6">
      <h2 id="task-approvals" className="text-sm font-semibold text-foreground">{t("taskApprovalsTitle")}</h2>
      <ul className="mt-3 divide-y divide-divider-subtle rounded-xl border border-border bg-card dark:divide-border">
        {approvals.map((approval) => (
          <li key={approval.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
            <div className="min-w-0 flex-1 basis-60 space-y-1 text-2sm break-words">
              <p className="font-medium text-foreground">{approval.title}</p>
              <div id={`task-approval-${approval.id}`} className="space-y-1">
                {approval.details.map((line, index) => <p key={index} className="whitespace-pre-line text-foreground">{line}</p>)}
              </div>
              <p className="text-muted-foreground">
                {t("taskApprovalsBy", { name: approval.approvedBy ?? t("remindersCreatorUnknown"), date: shortDay(new Date(approval.approvedAt), item.timeZone, locale) })}
              </p>
              {approval.state === "ended" ? <p className="text-destructive">{t("taskApprovalsEnded")}</p> : null}
              {approval.state === "manual" ? <p className="text-destructive">{t("taskApprovalsManual")}</p> : null}
              {approval.state === "automatic" ? <p className="text-foreground">{t("taskApprovalsAutomatic")}</p> : null}
            </div>
            {item.canManage ? (
              <Button size="sm" variant="outline" disabled={busy} aria-label={t("taskApprovalsRevokeOne", { title: approval.title })} aria-describedby={`task-approval-${approval.id}`} onClick={() => { setTarget(approval); setOpen(true); }}>
                {t("taskApprovalsRevoke")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent className="gap-4 p-6 data-[size=default]:sm:max-w-[420px]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("taskApprovalsRevokeTitle")}</AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-normal">{t(target?.state === "automatic" ? "taskApprovalsRevokeAutomaticDesc" : "taskApprovalsRevokeDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          {target ? (
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border px-4 py-3 text-2sm break-words text-foreground">
              <p className="font-medium">{target.title}</p>
              {target.details.map((line, index) => <p key={index} className="whitespace-pre-line">{line}</p>)}
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (target) void revoke(target);
                setOpen(false);
              }}
            >
              {t("taskApprovalsRevoke")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
