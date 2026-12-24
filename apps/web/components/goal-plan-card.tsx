"use client";

import * as React from "react";
import { Check, X } from "lucide-react";
import { cn } from "cn";

import { GoalRoute } from "@/components/goal-parts";
import { useCredits } from "@/components/starter-reward";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { automationTools } from "@/lib/automation-templates";
import { planAnswer, typedCap, type GoalPlan } from "@/lib/goal-plan";
import { useLocale } from "@/lib/i18n";
import type { ChatPromptOption, ResolvedMessagePrompt } from "@/lib/web-chat";

const serviceName = (provider: string) => (automationTools as Record<string, string>)[provider]
  ?? provider.split(/[_-]/).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");

/**
 * The card that starts a goal: its plan as the step line, and the terms. Everything on it comes from the text the
 * person approves (lib/goal-plan.ts), and the approval carries the cap that stands in the field.
 */
export function GoalPlanCard({ plan, resolved, surface, onSelect, className }: {
  plan: GoalPlan; resolved: ResolvedMessagePrompt; surface: "goal" | "chat"; onSelect: (option: ChatPromptOption) => void; className?: string;
}) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const credits = useCredits();
  const [cap, setCap] = React.useState(() => plan.cap === null ? "" : credits(plan.cap));
  const [invalid, setInvalid] = React.useState(false);
  const field = React.useRef<HTMLInputElement>(null);
  const id = React.useId();
  const answer = planAnswer(resolved);
  const settled = resolved.disabled && !resolved.paused;
  const [approve, decline] = resolved.prompt.options;
  const [reached, ...terms] = plan.doneWhen.split("\n");

  function decide(decision: "approved" | "declined", option: ChatPromptOption, capChanged = false) {
    trackProductEvent("waka_goal_plan_decided", { org_id: orgId, decision, cap_changed: capChanged, surface });
    onSelect(option);
  }
  function start() {
    if (plan.cap === null) return decide("approved", approve!);
    const chosen = typedCap(cap);
    if (!chosen) {
      setInvalid(true);
      return field.current?.focus();
    }
    decide("approved", { ...approve!, label: `${approve!.label} · ${chosen}`, goalCap: String(chosen) }, chosen !== plan.cap);
  }

  return (
    <section aria-labelledby={`${id}-title`} data-slot="goal-plan-card" data-open={!resolved.disabled || undefined} className={cn("@container/plan rounded-xl border border-border bg-card text-sm text-foreground [--surface:var(--card)]", className)}>
      <div className="p-6 @max-[480px]/plan:px-4 @max-[480px]/plan:py-5">
        <h2 id={`${id}-title`} data-flip="title" className="mb-5 text-lg leading-[26px] font-semibold break-words text-balance">{plan.title}</h2>
        <GoalRoute planned steps={plan.steps.map((step) => ({ step, done: false }))} end={reached} endNote={terms.join("\n")} />
      </div>
      <dl className="border-t border-divider-subtle px-6 py-3 dark:border-border @max-[480px]/plan:px-4 @max-[480px]/plan:py-2">
        <Term name={t("goalsPlanAccounts")}>
          {plan.accounts.length ? plan.accounts.map(({ provider, label }) => (
            <span key={`${provider} ${label}`} className="block break-words">{serviceName(provider)} <span className="text-muted-foreground">{label}</span></span>
          )) : (
            <>
              {t("goalsPlanNone")}
              <span className="block text-2sm text-pretty text-muted-foreground">{t("goalsPlanNoneDesc")}</span>
            </>
          )}
        </Term>
        {plan.cap === null ? null : (
          <>
            <Term name={settled ? t("goalsCap") : <label htmlFor={`${id}-cap`}>{t("goalsCap")}</label>}>
              {settled ? <span className="tabular-nums">{credits(answer?.cap ?? plan.cap)}</span> : (
                <Input
                  ref={field}
                  id={`${id}-cap`}
                  inputMode="numeric"
                  autoComplete="off"
                  value={cap}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? `${id}-error` : undefined}
                  onChange={(event) => {
                    setCap(event.target.value);
                    setInvalid(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing && !resolved.disabled) start();
                  }}
                  className="w-24 text-right tabular-nums"
                />
              )}
            </Term>
            {invalid ? <p id={`${id}-error`} role="alert" className="mb-2 text-right text-2sm text-destructive">{t("goalsPlanCapInvalid")}</p> : null}
          </>
        )}
        <Term name={t("goalsPlanFirst")}>{t("goalsPlanSoon")}</Term>
        {plan.shared ? (
          <Term name={t("goalsSee")}>
            {t("goalsSeeTeam")}
            <span className="block text-2sm text-pretty text-muted-foreground">{t("goalsSeeTeamDesc")}</span>
          </Term>
        ) : null}
      </dl>
      {settled ? (
        <p role="status" className="flex items-center gap-2 px-6 pb-6 text-muted-foreground @max-[480px]/plan:px-4 @max-[480px]/plan:pb-4">
          {answer ? answer.approved ? <Check aria-hidden className="size-3.5" /> : <X aria-hidden className="size-3.5" /> : null}
          {t(answer ? answer.approved ? "goalsPlanApproved" : "goalsPlanDeclined" : "goalsPlanOld")}
        </p>
      ) : (
        <div role="group" aria-label={t("chatResponseOptions")} className="flex flex-wrap gap-2 px-6 pb-6 @max-[480px]/plan:px-4 @max-[480px]/plan:pb-4">
          <Button className="@max-[480px]/plan:h-10" disabled={resolved.disabled} onClick={start}>{t("goalsPlanApprove")}</Button>
          <Button variant="ghost" className="text-muted-foreground hover:text-foreground @max-[480px]/plan:h-10" disabled={resolved.disabled} onClick={() => decide("declined", decline!)}>{t("goalsPlanDecline")}</Button>
        </div>
      )}
    </section>
  );
}

function Term({ name, children }: { name: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-6 py-1.5">
      <dt className="shrink-0 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}
