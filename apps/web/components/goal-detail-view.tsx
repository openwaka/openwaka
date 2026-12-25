"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRight, Circle, CircleCheck, CircleDot, Pause, Play, Square } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { GoalBadge, GoalMeta, SlackLink } from "@/components/goal-list-view";
import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { useReminderCopy } from "@/components/reminder-parts";
import { useCredits } from "@/components/starter-reward";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { changeOrgGoal } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import type { GoalDetail, GoalWatch } from "@/lib/goals";
import type { TranslationKey } from "@/lib/i18n";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";

const WATCH_KEYS: Record<GoalWatch["on"], TranslationKey> = {
  email: "goalsWatchEmail",
  reply: "goalsWatchReply",
  message: "goalsWatchMessage",
  event: "goalsWatchEvent",
};

export function GoalDetailView({ goalId }: { goalId: string }) {
  const { t } = useReminderCopy();
  const { orgId } = useWorkbenchOrg();
  // Coming back from Slack shows what changed there.
  const { data, error, reload } = useOrgResource(orgId ? orgResources.goal(orgId, goalId) : null, { revalidateOnFocus: true });
  if (error instanceof LoadError && error.status === 404) {
    return (
      <div className="space-y-6">
        <Breadcrumb title={null} />
        <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-card px-4 py-12 text-center">
          <p className="text-sm font-medium text-foreground">{t("goalsNotFoundTitle")}</p>
          <p className="text-2sm text-muted-foreground">{t("goalsNotFoundDesc")}</p>
          <Link href="/goals" className={cn(buttonVariants({ variant: "outline" }), "mt-4")}>{t("goalsBack")}</Link>
        </div>
      </div>
    );
  }
  if (orgId && data) return <Goal orgId={orgId} goal={data.goal as GoalDetail} reload={reload} />;
  if (error) {
    return (
      <div className="space-y-6">
        <Breadcrumb title={null} />
        <PageLoadError message={t("syncError", { error: t(errorCopyKey(loadErrorText(error))) })} onRetry={() => void reload()} />
      </div>
    );
  }
  return (
    <div aria-busy="true" className="space-y-8">
      <div className="space-y-6">
        <Skeleton className="h-5 w-40" />
        <div className="space-y-2">
          <Skeleton className="h-8 w-72 max-w-full" />
          <Skeleton className="h-5 w-48" />
        </div>
      </div>
      <Columns side={<Skeleton className="h-40 w-full" />}>
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
      </Columns>
    </div>
  );
}

function Goal({ orgId, goal, reload }: { orgId: string; goal: GoalDetail; reload: () => Promise<unknown> }) {
  const { t, formatAt } = useReminderCopy();
  const timeZone = useMemberTimeZone();
  const credits = useCredits();
  const [busy, setBusy] = React.useState(false);
  const [dialog, setDialog] = React.useState<"stop" | "cap" | null>(null);
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  const open = !goal.endedAt;
  const current = open ? goal.plan.findIndex((step) => !step.done) : -1;

  /** Returns the error code, or null once the page shows the change. */
  const change = async (input: Parameters<typeof changeOrgGoal>[2]): Promise<string | null> => {
    setBusy(true);
    const { status, body } = await changeOrgGoal(orgId, goal.id, input);
    const code = status === 200 ? null : typeof body.error === "string" ? body.error : `HTTP ${status}`;
    // A refusal means the goal changed in Slack, so show its state either way.
    await reload().catch(() => undefined);
    setBusy(false);
    return code;
  };
  const act = async (action: "pause" | "resume" | "stop") => {
    const code = await change({ action });
    if (code) toast.error(t(errorCopyKey(code)));
    // The button that opened the dialog is gone.
    else if (action === "stop") titleRef.current?.focus();
  };
  const toggle = () => {
    if (goal.state !== "paused") return void act("pause");
    // At its cap a goal continues only with a higher one, and raising the cap also resumes it.
    if (goal.credits && goal.credits.used >= goal.credits.cap) return setDialog("cap");
    void act("resume");
  };

  return (
    <div className="min-w-0 space-y-8">
      <div className="space-y-6">
        <Breadcrumb title={goal.title} />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-2">
            <h1 ref={titleRef} tabIndex={-1} className="text-2.5xl leading-tight font-semibold tracking-[-0.01em] break-words text-foreground outline-hidden">
              {goal.title}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-2sm text-muted-foreground">
              <GoalBadge state={goal.state} />
              <span className="min-w-0 break-words"><GoalMeta goal={goal} next={false} /></span>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {goal.slackUrl ? <SlackLink href={goal.slackUrl} label="goalsOpenThread" variant="outline" /> : null}
            {open ? (
              <>
                <Button variant="outline" disabled={busy} focusableWhenDisabled onClick={toggle}>
                  {goal.state === "paused" ? <Play strokeWidth={1.7} /> : <Pause strokeWidth={1.7} />}
                  {t(goal.state === "paused" ? "remindersActionResume" : "remindersActionPause")}
                </Button>
                <Button variant="outline" disabled={busy} focusableWhenDisabled onClick={() => setDialog("stop")}>
                  <Square strokeWidth={1.7} />
                  {t("goalsStop")}
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {goal.state === "waiting" && goal.waitingFor ? (
        <section aria-labelledby="goal-waiting" className="flex flex-col gap-4 rounded-xl border border-warning/30 bg-warning-bg p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="min-w-0 space-y-1">
            <h2 id="goal-waiting" className="text-sm font-semibold text-warning">{t("goalsWaiting")}</h2>
            <p className="text-sm break-words whitespace-pre-line text-foreground">{goal.waitingFor}</p>
          </div>
          {goal.slackUrl ? <SlackLink href={goal.slackUrl} label="goalsAnswer" /> : null}
        </section>
      ) : null}

      <Columns
        side={open || goal.credits ? (
          <div className="space-y-5 rounded-xl border border-border bg-card p-4 sm:p-5">
            {open ? (
              <SideItem title={t("goalsNext")}>
                <p className="tabular-nums">{goal.state === "paused" ? t("goalsPaused") : formatAt(goal.nextCheckAt, timeZone) || "—"}</p>
              </SideItem>
            ) : null}
            {goal.credits ? (
              <SideItem
                title={t("goalsCap")}
                action={open ? (
                  <button
                    type="button"
                    onClick={() => setDialog("cap")}
                    aria-label={`${t("goalsCapChange")}: ${t("goalsCap")}`}
                    className="rounded-sm text-2sm text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {t("goalsCapChange")}
                  </button>
                ) : null}
              >
                <p className="tabular-nums">{t("goalsCapUsed", { used: credits(goal.credits.used), cap: credits(goal.credits.cap) })}</p>
              </SideItem>
            ) : null}
            {open && goal.state !== "paused" && goal.watches?.length ? (
              <SideItem title={t("goalsWatches")}>
                <ul className="space-y-1">
                  {goal.watches.map((watch, index) => <li key={index}>{t(WATCH_KEYS[watch.on], { name: watch.name })}</li>)}
                </ul>
              </SideItem>
            ) : null}
          </div>
        ) : null}
      >
        {goal.result ? <Panel title={t("goalsResult")}><Markdown source={goal.result} className="[&>:first-child]:mt-0 [&>:last-child]:mb-0" /></Panel> : null}
        <Panel title={t("goalsDoneWhen")}>
          <p className="break-words whitespace-pre-line">{goal.doneWhen}</p>
          {goal.progress ? <p className="mt-2 break-words whitespace-pre-line text-muted-foreground">{goal.progress}</p> : null}
        </Panel>
        <Panel title={t("goalsPlan")}>
          <ol className="space-y-3">
            {goal.plan.map(({ step, done }, index) => {
              const Icon = done ? CircleCheck : index === current ? CircleDot : Circle;
              return (
                <li key={index} aria-current={index === current ? "step" : undefined} className="flex items-start gap-3">
                  <Icon
                    role="img"
                    aria-label={t(done ? "goalsDone" : index === current ? "goalsActive" : "goalsStepTodo")}
                    strokeWidth={1.7}
                    className={cn("mt-0.5 size-4 shrink-0", done ? "text-success" : index === current ? "text-primary" : "text-input-hover")}
                  />
                  <span className={cn("min-w-0 break-words", index === current ? "font-medium" : !done && "text-muted-foreground")}>{step}</span>
                </li>
              );
            })}
          </ol>
        </Panel>
        {goal.log?.length ? (
          <Panel title={t("goalsHistory")}>
            <ol className="space-y-4">
              {goal.log.map(({ at, text }, index) => (
                <li key={index} className="flex flex-col gap-1 sm:flex-row sm:gap-4">
                  <time dateTime={at} className="shrink-0 text-2sm leading-5 text-muted-foreground tabular-nums sm:w-32">{formatAt(at, timeZone)}</time>
                  {/* Finishing logs a short copy of the result, which has its own panel. */}
                  <span className="min-w-0 break-words whitespace-pre-line">{goal.result && index === 0 ? t("goalsDone") : text}</span>
                </li>
              ))}
            </ol>
          </Panel>
        ) : null}
      </Columns>

      <AlertDialog open={dialog === "stop"} onOpenChange={(next) => setDialog(next ? "stop" : null)}>
        <AlertDialogContent className="gap-4 p-6 data-[size=default]:sm:max-w-[420px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{t("goalsStopTitle", { title: goal.title })}</AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-normal">{t("goalsStopDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setDialog(null);
                void act("stop");
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("goalsStopConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {goal.credits ? (
        <Dialog open={dialog === "cap"} onOpenChange={(next) => setDialog(next ? "cap" : null)}>
          <DialogContent>
            <CapForm credits={goal.credits} busy={busy} onClose={() => setDialog(null)} onSave={(capCredits) => change({ action: "cap", capCredits })} />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

/** Whole credits above what is used. The dialog mounts it on each opening, so it starts from the saved cap. */
function CapForm({ credits: { used, cap }, busy, onClose, onSave }: {
  credits: { used: number; cap: number }; busy: boolean; onClose: () => void; onSave: (credits: number) => Promise<string | null>;
}) {
  const { t } = useReminderCopy();
  const format = useCredits();
  const [value, setValue] = React.useState(String(cap));
  const [error, setError] = React.useState<string | null>(null);
  const id = React.useId();
  const save = async () => {
    const next = /^\d{1,9}$/.test(value.trim()) ? Number(value) : 0;
    if (next <= used) return setError(t("goalsCapInvalid", { used: format(used) }));
    const code = await onSave(next);
    if (code) setError(t(errorCopyKey(code)));
    else onClose();
  };
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("goalsCap")}</DialogTitle>
        <DialogDescription>{t("goalsCapDesc")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Input
          aria-label={t("goalsCap")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id : undefined}
          inputMode="numeric"
          autoComplete="off"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          className="tabular-nums"
        />
        {error ? <p id={id} role="alert" className="text-2sm text-destructive">{error}</p> : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("cancel")}</Button>
        <Button type="submit" disabled={busy} focusableWhenDisabled>{t("save")}</Button>
      </DialogFooter>
    </form>
  );
}

function Columns({ side, children }: { side: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={cn("grid items-start gap-6", side && "lg:grid-cols-[minmax(0,1fr)_280px]")}>
      <div className="min-w-0 space-y-6">{children}</div>
      {side ? <aside className="min-w-0">{side}</aside> : null}
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4 text-sm text-foreground sm:p-5">
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function SideItem({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-1 text-2sm break-words text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Breadcrumb({ title }: { title: string | null }) {
  const { t } = useReminderCopy();
  return (
    <nav aria-label={t("skillsBreadcrumb")} className="flex min-w-0 items-center gap-1.5 text-2sm text-muted-foreground">
      <Link href="/goals" className="hover:text-foreground">{t("navGoals")}</Link>
      {title ? (
        <>
          <ChevronRight className="size-3.5 shrink-0 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
          <span aria-current="page" className="truncate text-foreground">{title}</span>
        </>
      ) : null}
    </nav>
  );
}
