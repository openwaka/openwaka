"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock } from "lucide-react";
import { toast } from "sonner";

import { PageLoadError } from "@/components/page-header";
import { MetaDot, useReminderCopy } from "@/components/reminder-parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RoutinesPage, RoutineView } from "@/lib/api/proactive-routines";
import type { TranslationKey } from "@/lib/i18n";

const PAUSE_REASONS: Record<NonNullable<RoutineView["pauseReason"]>, TranslationKey> = {
  manual: "routinePausedManual",
  not_enabled: "routineNotEnabled",
  quiet_small_workspace: "routinePausedSmall",
  quiet_free_84d: "routinePausedFree",
};

/** The two checks Waka runs on its own. Admins pause and resume them. There is nothing to edit or delete. */
export function SystemRoutinesView({ orgId }: { orgId: string }) {
  const { t, locale, formatAt } = useReminderCopy();
  const [view, setView] = useState<RoutinesPage | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const root = `/api/orgs/${encodeURIComponent(orgId)}/proactive-routines`;

  // The server names the routines in the page's language, so a language switch loads them again.
  useEffect(() => {
    const controller = new AbortController();
    fetch(root, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error();
      const next = await response.json() as RoutinesPage;
      if (!controller.signal.aborted) setView(next);
    }).catch(() => { if (!controller.signal.aborted) setView("error"); });
    return () => controller.abort();
  }, [root, attempt, locale]);

  async function toggle({ kind, status, pauseReason }: RoutineView) {
    const action = status === "active" ? "pause" : "resume";
    setBusy(true);
    try {
      const response = await fetch(`${root}/${kind}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }),
      });
      if (!response.ok) throw new Error();
      setView(await response.json() as RoutinesPage);
      toast.success(t(action === "pause" ? "routinePaused" : pauseReason === "not_enabled" ? "routineTurnedOn" : "routineResumed"));
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setBusy(false);
    }
  }

  if (view === "error") return <PageLoadError message={t("errorGeneric")} onRetry={() => setAttempt(attempt + 1)} />;
  if (!view) return <p role="status">{t("liveDataLoading")}</p>;
  return (
    <ul aria-label={t("systemRoutines")} className="divide-y divide-divider-subtle overflow-hidden rounded-xl border border-border bg-card">
      {view.items.map(item => {
        const active = item.status === "active", off = item.pauseReason === "not_enabled";
        const last = item.lastRunAt && `${t("remindersColLastRun")} · ${formatAt(item.lastRunAt, view.timeZone)}`;
        return (
          <li key={item.kind} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:gap-6">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                {item.title}
                <Badge variant={active ? "success" : "secondary"}>{t(active ? "remindersFilterActive" : off ? "routineOff" : "remindersFilterPaused")}</Badge>
              </p>
              <p className="text-[13px] text-muted-foreground">{item.description}</p>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
                {item.pauseReason ? t(PAUSE_REASONS[item.pauseReason])
                  : !view.chatConnected ? <Link href="/channels" className="font-medium text-foreground hover:underline">{t("routineNeedsChat")}</Link>
                  : item.nextEligibleAt ? (
                    <span className="inline-flex items-center gap-[5px]">
                      <Clock className="size-3.5 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
                      {t("routineNextCheck", { time: formatAt(item.nextEligibleAt, view.timeZone) })}
                    </span>
                  ) : null}
                {last ? <><MetaDot />{last}</> : null}
              </p>
              {view.noSlackChannels && item.nextEligibleAt ? (
                <p className="text-[13px] text-muted-foreground">
                  {t("routineNoChannels")}
                  {view.canManage ? <>{" "}<Link href="/channels/slack" className="font-medium text-foreground hover:underline">{t("slackJoinOpen")}</Link></> : null}
                </p>
              ) : null}
            </div>
            {view.canManage ? (
              <Button variant="outline" size="sm" className="self-start sm:self-center" disabled={busy} onClick={() => void toggle(item)}
                aria-label={t(active ? "routinePauseAria" : off ? "routineTurnOnAria" : "routineResumeAria", { title: item.title })}>
                {t(active ? "remindersActionPause" : off ? "routineTurnOn" : "remindersActionResume")}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
