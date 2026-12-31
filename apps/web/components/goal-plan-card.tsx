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
import { goalCapNote, planAnswer, typedCap, type GoalPlan } from "@waka/protocol/goal-plan";
import { useLocale } from "@/lib/i18n";
import { namesService, serviceName } from "@/lib/service-name";
import type { ChatPromptOption, ResolvedMessagePrompt } from "@waka/protocol/web-chat";

/**
 * The card that starts a goal: its plan as the step line, and the terms. Everything on it comes from the text the
 * person approves (lib/goal-plan.ts), and the approval carries the cap that stands in the field.
 */
export function GoalPlanCard({ plan, resolved, surface, onSelect, className }: {
  plan: GoalPlan; resolved: ResolvedMessagePrompt; surface: "goal" | "chat"; onSelect: (option: ChatPromptOption) => void; className?: string;
}) {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const credits = useCredits();
  const [cap, setCap] = React.useState(() => plan.cap === null ? "" : credits(plan.cap));
  const [invalid, setInvalid] = React.useState(false);
  const field = React.useRef<HTMLInputElement>(null);
  const id = React.useId();
  const answer = planAnswer(resolved);
  const settled = resolved.disabled && !resolved.paused;
  const fixed = settled || resolved.readOnly;
  const [approve, decline] = resolved.prompt.options;
  const chosen = fixed ? null : typedCap(cap);
  const [reached, ...terms] = plan.doneWhen.split("\n");
  const decidedRef = React.useRef(false);
  React.useEffect(() => {
    if (!resolved.disabled) decidedRef.current = false;
  }, [resolved.disabled, resolved.prompt]);

  function decide(decision: "approved" | "declined", option: ChatPromptOption, capChanged = false) {
    if (decidedRef.current || resolved.disabled) return;
    if (typeof navigator === "undefined" || navigator.onLine) decidedRef.current = true;
    trackProductEvent("waka_goal_plan_decided", { org_id: orgId, decision, cap_changed: capChanged, surface });
    onSelect(option);
  }
  function start() {
    if (plan.cap === null) return decide("approved", approve!);
    if (!chosen) {
      setInvalid(true);
      return field.current?.focus();
    }
    decide("approved", { ...approve!, label: `${approve!.label} · ${chosen}`, goalCap: String(chosen) }, chosen !== plan.cap);
  }

  return (
    <section aria-labelledby={`${id}-title`} data-slot="goal-plan-card" data-open={!resolved.disabled || undefined} className={cn("@container/plan rounded-xl border border-border bg-card text-sm text-foreground [--surface:var(--card)]", className)}>
      <div className="p-6 @max-[480px]/plan:px-4 @max-[480px]/plan:py-5">
        <h2 id={`${id}-title`} className="mb-5 text-lg leading-[26px] font-semibold break-words text-balance">{plan.title}</h2>
        <GoalRoute planned steps={plan.steps.map((step) => ({ step, done: false }))} end={reached} endNote={terms.join("\n")} />
      </div>
      <dl className="border-t border-divider-subtle px-6 py-3 dark:border-border @max-[480px]/plan:px-4 @max-[480px]/plan:py-2">
        {plan.accounts.length ? (
          <div className="py-3">
            <dt className="mb-2 text-muted-foreground">{t("goalsPlanAccounts")}</dt>
            <dd>
              <ul className="divide-y divide-divider-subtle rounded-md border border-divider-subtle dark:divide-border dark:border-border">
                {plan.accounts.map(({ provider, label }) => (
                  <li key={`${provider} ${label}`} className="flex items-baseline justify-between gap-4 px-3 py-2">
                    <span className="min-w-0 break-words">{label}</span>
                    {namesService(label, provider) ? null : <span className="max-w-1/2 shrink-0 text-right text-2sm text-muted-foreground">{serviceName(provider)}</span>}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-2sm text-pretty text-muted-foreground">{plan.notice}</p>
            </dd>
          </div>
        ) : <Term name={t("goalsPlanAccounts")}><span className="block text-2sm text-pretty">{plan.notice}</span></Term>}
        {plan.cap === null ? null : (
          <>
            <Term name={fixed ? t("goalsCap") : <label htmlFor={`${id}-cap`}>{t("goalsCap")}</label>}>
              {fixed ? <span className="tabular-nums">{credits(answer?.cap ?? plan.cap)}</span> : (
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
                  className="w-24 text-right tabular-nums"
                />
              )}
            </Term>
            {invalid ? <p id={`${id}-error`} role="alert" className="mb-2 text-right text-2sm text-destructive">{t("goalsPlanCapInvalid")}</p> : null}
            {chosen ? <p className="mb-2 text-2sm text-pretty text-muted-foreground">{goalCapNote(locale, chosen, surface === "goal")}</p> : null}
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
          {!answer ? t("goalsPlanOld") : resolved.owner ? t(answer.approved ? "goalsTheyApprovedPlan" : "goalsTheyDeclinedPlan", { name: resolved.owner })
            : t(answer.approved ? "goalsPlanApproved" : "goalsPlanDeclined")}
        </p>
      ) : fixed ? null : (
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
