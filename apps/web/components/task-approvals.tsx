"use client";

import * as React from "react";
import { toast } from "sonner";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
  const { data, reload } = useOrgResource(orgResources.taskApprovals(organizationId, item.id));
  const [target, setTarget] = React.useState<TaskApproval | null>(null);
  const [busy, setBusy] = React.useState(false);
  // An edit of the task can end approvals.
  const seen = React.useRef(item);
  React.useEffect(() => {
    if (seen.current === item) return;
    seen.current = item;
    void reload();
  }, [item, reload]);

  const approvals = (data?.approvals ?? []) as TaskApproval[];
  if (!approvals.length) return null;

  const revoke = async (approval: TaskApproval) => {
    setBusy(true);
    const result = await revokeTaskApproval(organizationId, item.id, approval.id);
    // Somebody else may have revoked it first.
    if (result.status === 200 || result.status === 404) toast.success(t("taskApprovalsRevoked"));
    else toast.error(t("taskApprovalsRevokeFailed"));
    await reload();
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
              {approval.details.map((line, index) => <p key={index} className="whitespace-pre-line text-foreground">{line}</p>)}
              <p className="text-muted-foreground">
                {t("taskApprovalsBy", { name: approval.approvedBy ?? t("remindersCreatorUnknown"), date: shortDay(new Date(approval.approvedAt), item.timeZone, locale) })}
              </p>
              {approval.counts ? null : <p className="text-destructive">{t("taskApprovalsEnded")}</p>}
            </div>
            {item.canManage ? (
              <Button size="sm" variant="outline" disabled={busy} aria-label={t("taskApprovalsRevokeOne", { title: approval.title })} onClick={() => setTarget(approval)}>
                {t("taskApprovalsRevoke")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <AlertDialog open={target !== null} onOpenChange={(open) => { if (!open) setTarget(null); }}>
        <AlertDialogContent className="gap-4 p-6 data-[size=default]:sm:max-w-[420px]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("taskApprovalsRevokeTitle")}</AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-normal">{t("taskApprovalsRevokeDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (target) void revoke(target);
                setTarget(null);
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
