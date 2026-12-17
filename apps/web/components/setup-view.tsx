"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check } from "lucide-react";

import { ChannelLogo } from "@/components/brand-icons";
import { ImessageLinkRow } from "@/components/imessage-link-row";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { TaskChannelLogo } from "@/components/reminder-parts";
import { TelegramLinkRow } from "@/components/telegram-link-row";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { readSlackConnection } from "@/lib/api/real-client";
import { soonOnceAt } from "@/lib/api/reminder-view-model";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import type { ChatAppId } from "@/lib/chat-apps";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { parseSlackConnection } from "@/lib/slack-connection-view";
import { cn } from "@/lib/utils";
import { useDemo, type ReminderTarget } from "@/lib/state";

type Progress = { apps: ChatAppId[]; linked: ChatAppId[]; tools: boolean; routine: boolean; teammates: boolean };

const APP_NAME: Record<ChatAppId, string> = { slack: "Slack", telegram: "Telegram", whatsapp: "WhatsApp", imessage: "iMessage" };

function isChatApp(value: string | null): value is ChatAppId {
  return value === "slack" || value === "telegram" || value === "whatsapp" || value === "imessage";
}

function parseProgress(body: Record<string, unknown>): Progress | null {
  const apps = Array.isArray(body.apps) ? body.apps.filter((app): app is ChatAppId => typeof app === "string" && isChatApp(app)) : null;
  const linked = Array.isArray(body.linked) ? body.linked.filter((app): app is ChatAppId => typeof app === "string" && isChatApp(app)) : null;
  if (!apps || !linked) return null;
  return { apps, linked, tools: body.tools === true, routine: body.routine === true, teammates: body.teammates === true };
}

/**
 * The setup page a new team lands on (`/setup?app=<chat app or web>`): link the chat app chosen at team creation,
 * connect a tool and have Waka do one thing, make it a routine, and invite teammates. Each step shows done from the
 * team's real state (GET /api/orgs/{orgId}/setup), read again when the window regains focus.
 */
export function SetupView() {
  const { t } = useLocale();
  const { organizationId, reloadWorkbench } = useDemo();
  const chosen = useSearchParams().get("app");
  const [progress, setProgress] = React.useState<Progress | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async () => {
    if (!organizationId) return;
    try {
      const response = await fetch(`/api/orgs/${organizationId}/setup`, { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      const next = response.ok ? parseProgress(body) : null;
      if (next) {
        setProgress(next);
        setError(null);
      } else {
        setError(typeof body?.error === "string" ? body.error : "request_failed");
      }
    } catch {
      setError("request_failed");
    }
  }, [organizationId]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  // A newly linked app becomes a target for the first task: read the targets again.
  const linkedKey = progress?.linked.join(",") ?? null;
  const seenLinked = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (linkedKey === null) return;
    if (seenLinked.current !== null && seenLinked.current !== linkedKey) reloadWorkbench();
    seenLinked.current = linkedKey;
  }, [linkedKey, reloadWorkbench]);

  // The app chosen at team creation, when this deployment offers it; else every offered app is a way to finish step 1.
  const app = progress && isChatApp(chosen) && progress.apps.includes(chosen) ? chosen : null;
  const appDone = progress ? (app ? progress.linked.includes(app) : progress.linked.length > 0) : false;

  return (
    <div className="mx-auto w-full max-w-[720px] space-y-8">
      <PageHeader title={t("setupTitle")} />
      {error && !progress ? <PageLoadError message={t(errorCopyKey(error))} onRetry={() => void refresh()} /> : null}
      {!progress ? (
        error ? null : <Skeleton className="h-64 w-full" />
      ) : (
        <ol aria-label={t("setupTitle")} className="space-y-4">
          <Step number={1} done={appDone} title={app ? t(app === "slack" ? "setupStepSlack" : "setupStepApp", { app: APP_NAME[app] }) : t("setupStepAnyApp")}>
            {organizationId ? <AppStep orgId={organizationId} app={app} progress={progress} onChange={() => void refresh()} /> : null}
          </Step>
          <Step number={2} done={progress.tools} title={t("setupStepTools")} action={<StepLink href="/connector" label={t("setupBrowseTools")} />}>
            <TryOneThing preferred={app} onScheduled={() => void refresh()} />
          </Step>
          <Step number={3} done={progress.routine} title={t("setupStepRoutine")} action={<StepLink href="/reminders" label={t("setupNewTask")} />} />
          <Step number={4} done={progress.teammates} title={t("setupStepTeam")} action={<StepLink href="/members" label={t("setupInvite")} />} />
        </ol>
      )}
      <div className="flex justify-end">
        <Link href={CONSOLE_HOME} className={buttonVariants()}>{t("setupFinish")}</Link>
      </div>
    </div>
  );
}

function Step({ number, done, title, action, children }: {
  number: number;
  done: boolean;
  title: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { t } = useLocale();
  return (
    <li className="space-y-3 border border-border bg-card p-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums",
            done ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground",
          )}
        >
          {done ? <Check className="size-3.5" /> : number}
        </span>
        <h2 className="min-w-0 flex-1 text-[15px] font-medium">{title}</h2>
        {done ? <span className="text-[13px] text-muted-foreground">{t("setupDone")}</span> : action}
      </div>
      {children ? <div className="pl-10">{children}</div> : null}
    </li>
  );
}

function StepLink({ href, label }: { href: string; label: string }) {
  return <Link href={href} className={buttonVariants({ variant: "outline", size: "sm" })}>{label}</Link>;
}

/** Step 1: the chosen app's own link card (Telegram, iMessage), a link to its dialog or to Slack, or to Chat apps. */
function AppStep({ orgId, app, progress, onChange }: { orgId: string; app: ChatAppId | null; progress: Progress; onChange(): void }) {
  const { t } = useLocale();
  const [slackInstall, setSlackInstall] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (app !== "slack" || progress.linked.includes("slack")) return;
    let cancelled = false;
    void readSlackConnection(orgId).then((result) => {
      if (!cancelled && result.status === 200) setSlackInstall(parseSlackConnection(result.body)?.installUrl ?? null);
    });
    return () => { cancelled = true; };
  }, [app, orgId, progress.linked]);

  // A linked app reports back through the card; the step reads its state again.
  const linked = app ? progress.linked.includes(app) : false;
  React.useEffect(() => {
    if (!app || linked || (app !== "telegram" && app !== "imessage")) return;
    const timer = window.setInterval(onChange, 5_000);
    return () => window.clearInterval(timer);
  }, [app, linked, onChange]);

  if (app === "telegram") return <TelegramLinkRow orgId={orgId} />;
  if (app === "imessage") return <ImessageLinkRow orgId={orgId} />;
  if (linked) return null;
  if (app === "slack") {
    // A full-page navigation: the install route redirects to Slack's approval page.
    return slackInstall ? (
      <a href={slackInstall} className={cn(buttonVariants({ size: "sm" }), "gap-2")}>
        <ChannelLogo id="slack" className="size-4" />
        {t("slackAddToSlack")}
      </a>
    ) : (
      <StepLink href="/channels" label={t("setupOpenChatApps")} />
    );
  }
  if (app === "whatsapp") return <StepLink href="/channels?connect=whatsapp" label={t("whatsappConnect")} />;
  return progress.linked.length === 0 ? <StepLink href="/channels" label={t("setupOpenChatApps")} /> : null;
}

/**
 * "Let Waka do it": a one-off task that runs right away, so the result arrives where the member will use Waka (their
 * linked chat app, else web chat) like any scheduled result.
 */
function TryOneThing({ preferred, onScheduled }: { preferred: ChatAppId | null; onScheduled(): void }) {
  const { t } = useLocale();
  const { state, addReminder } = useDemo();
  const zone = useMemberTimeZone();
  const targets = state.reminderTargets;
  const [instruction, setInstruction] = React.useState(() => t("setupTryDefault"));
  const [picked, setPicked] = React.useState<ReminderTarget | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ ok: true; target: ReminderTarget } | { ok: false; error: string } | null>(null);
  const fallback = targets.find((target) => target === preferred) ?? targets.find((target) => target !== "web") ?? "web";
  const target = picked && targets.includes(picked) ? picked : fallback;
  const targetName = (value: ReminderTarget) => value === "web" ? t("remindersChannelWeb") : APP_NAME[value];

  async function run() {
    const text = instruction.trim();
    if (!text || busy) return;
    setBusy(true);
    setResult(null);
    const title = Array.from(text).slice(0, 60).join("");
    const written = await addReminder({
      title, instruction: text, chatId: null, visibility: "personal", contextMode: "task",
      schedule: { kind: "once", at: soonOnceAt(zone) }, platform: target,
    });
    setBusy(false);
    setResult(written.error ? { ok: false, error: written.error } : { ok: true, target });
    if (!written.error) onScheduled();
  }

  return (
    <section aria-label={t("setupTryTitle")} className="space-y-2.5 border-t border-border pt-3">
      <h3 className="text-[13px] font-medium">{t("setupTryTitle")}</h3>
      <Textarea aria-label={t("setupTryTitle")} value={instruction} onChange={(event) => setInstruction(event.target.value)} rows={2} maxLength={2000} />
      <div className="flex flex-wrap items-center gap-2">
        {targets.length > 1 ? (
          <Select value={target} onValueChange={(value) => setPicked(targets.find((item) => item === value) ?? null)}>
            <SelectTrigger className="h-8 w-auto min-w-40" aria-label={t("remindersFieldTarget")}>
              <SelectValue>
                {(value) => (
                  <span className="flex items-center gap-2">
                    <TaskChannelLogo channel={value as ReminderTarget} className="size-4" />
                    {targetName(value as ReminderTarget)}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {targets.map((value) => (
                <SelectItem key={value} value={value}>
                  <span className="flex items-center gap-2">
                    <TaskChannelLogo channel={value} className="size-4" />
                    {targetName(value)}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <Button type="button" size="sm" disabled={busy || !instruction.trim()} onClick={() => void run()}>{t("setupTryRun")}</Button>
      </div>
      <p aria-live="polite" className={cn("min-h-4 text-[13px]", result?.ok === false ? "text-destructive" : "text-muted-foreground")}>
        {result?.ok ? t("setupTryScheduled", { target: targetName(result.target) }) : result ? t(errorCopyKey(result.error)) : null}
      </p>
    </section>
  );
}
