"use client";

import * as React from "react";
import { CircleCheck, Clock, GraduationCap, Link2, Plug, Target, X } from "lucide-react";
import type { PluginRemoval } from "@/lib/api/plugin-removal";
import { useLocale } from "@/lib/i18n";
import { localeTag } from "@/lib/locale";
import { Button } from "./ui/button";
import { PageLoadError } from "./page-header";

type Work = Pick<PluginRemoval, "tasks" | "incomplete"> & { orgId: string };
export type RemovalNotice = Work & { title: string };

function WorkList({ tasks, incomplete, orgId }: Work) {
  const { t, locale } = useLocale();
  const time = new Intl.DateTimeFormat(localeTag(locale), { dateStyle: "medium", timeStyle: "short" });
  return <div className="space-y-2">
    {tasks.length > 0 && <ul className="divide-y rounded-xl border">{tasks.map(item => {
      const goal = item.kind === "goal";
      const Icon = goal ? Target : Clock;
      const path = (goal ? "/goals/" : "/reminders/") + encodeURIComponent(item.id);
      return <li key={item.id} className="flex items-center gap-3 p-3">
        <Icon className="size-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{item.title}</p>
          <p className="text-2sm text-muted-foreground">{t(goal ? "pluginGoal" : "pluginScheduled")}
            {item.paused ? " · " + t("goalsPaused") : item.next && " · " + t("remindersNextRun", { time: time.format(new Date(item.next)) })}</p>
        </div>
        <a className="shrink-0 font-medium text-primary underline-offset-4 hover:underline" href={path + "?org=" + encodeURIComponent(orgId)}
          target="_blank" rel="noopener noreferrer" aria-label={t("remindersOpenRuns", { title: item.title })}>{t("pluginViewWork")}</a>
      </li>;
    })}</ul>}
    {incomplete ? <p role="alert" className="font-medium">{t("pluginCheckIncomplete")}</p>
      : !tasks.length && <p>{t("pluginNoneFound")}</p>}
    <p className="text-2sm text-muted-foreground">{t("pluginWorkNote")}</p>
  </div>;
}

export function RemovalImpact({ impact, orgId, retry }: { impact: PluginRemoval | null | undefined; orgId: string; retry: () => void }) {
  const { t } = useLocale();
  if (impact === undefined) return <p role="status">{t("skillsChecking")}</p>;
  if (!impact) return <PageLoadError message={t("pluginLoadFailed")} onRetry={retry} />;
  const { skills, services } = impact;
  return <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
    <section className="space-y-2">
      <h3 className="font-semibold">{t("pluginWillRemove")}</h3>
      <ul className="divide-y rounded-xl border">
        {!!skills.length && <li className="flex items-start gap-3 p-3">
          <GraduationCap className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div><p className="font-medium">{t(skills.length === 1 ? "pluginOneSkill" : "pluginSkills", { n: skills.length })}</p>
            <p className="text-2sm text-muted-foreground">{skills.join(", ")}</p></div>
        </li>}
        {services.map(service => <li key={service.name} className="flex items-start gap-3 p-3">
          <Plug className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div><p className="font-medium">{service.name} · {service.domain}</p>
            <p className="text-2sm text-muted-foreground">{t("pluginRemoveService")}</p></div>
        </li>)}
        {!services.length && !skills.length && <li className="p-3">{t("pluginOnlyPackage")}</li>}
      </ul>
    </section>
    {!!skills.length && <section className="space-y-2">
      <h3 className="font-semibold">{t("pluginAffected")}</h3>
      <WorkList tasks={impact.tasks} incomplete={impact.incomplete} orgId={orgId} />
    </section>}
    <section className="space-y-2">
      <h3 className="font-semibold">{t("pluginWillKeep")}</h3>
      <div className="flex items-center gap-3 rounded-xl border p-3"><Link2 className="size-4 shrink-0" aria-hidden />{t("pluginSeparate")}</div>
    </section>
  </div>;
}

export function RemovedPlugin({ notice, dismiss }: { notice: RemovalNotice; dismiss: () => void }) {
  const { t } = useLocale();
  const [open, setOpen] = React.useState(false);
  return <div className="mb-5 min-w-0 space-y-3 rounded-xl border bg-card p-3 text-sm [overflow-wrap:anywhere]">
    <div className="flex items-start gap-3">
      <CircleCheck className="mt-1 size-4 shrink-0" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        <p role="status"><span className="font-medium">{t("pluginRemoved", { name: notice.title })}</span> · {t("pluginSeparate")}</p>
        {(notice.tasks.length > 0 || notice.incomplete) && <button type="button" className="cursor-pointer font-medium text-primary hover:underline"
          aria-expanded={open} onClick={() => setOpen(!open)}>{t("pluginReviewWork")}</button>}
      </div>
      <Button aria-label={t("close")} variant="ghost" size="icon-sm" onClick={dismiss}><X /></Button>
    </div>
    {open && <WorkList {...notice} />}
  </div>;
}
