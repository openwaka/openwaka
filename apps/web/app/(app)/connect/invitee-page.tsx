"use client";

import { ChevronRight, LoaderCircle } from "lucide-react";
import { cn } from "cn";

import { Button, buttonVariants } from "@/components/ui/button";
import { WakaMark } from "@/components/waka-mark";
import { DEPARTMENT_NAME, DEPARTMENTS, type Department } from "@/lib/departments";
import { useLocale } from "@/lib/i18n";

import { cardClass, ctaClass, plainCtaClass } from "../start/start-page";
import { Notice, StartOnceScript, useStartOnce } from "./connect-view";

export const linkClass = "text-md font-medium text-primary hover:underline focus-visible:rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** What a tools link opens, in each of its states. It names the one person whom the link is for. Made for a phone. */
export function InviteePage({ personName, orgName, children }: { personName: string; orgName: string; children: React.ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-[480px] flex-col bg-background text-foreground">
      <StartOnceScript />
      <header className="flex items-center justify-between gap-3 px-5 pt-5">
        <WakaMark className="size-9 shrink-0" />
        <p className="min-w-0 truncate text-sm text-muted-foreground">{t("connectToolsFor", { name: personName, org: orgName })}</p>
      </header>
      {children}
    </div>
  );
}

const MARK: Record<Department, string> = {
  marketing: "#FF6B35", sales: "#12996B", engineering: "#111111", finance: "#FAB515", operations: "#5DADEC", other: "#A8A8A8",
};

/** The color that stands for a department, next to its name. */
function DepartmentMark({ department }: { department: Department }) {
  return <span aria-hidden className="size-3 shrink-0 rounded-xs" style={{ backgroundColor: MARK[department] }} />;
}

type Invitee = { token: string; personName: string; orgName: string };

/** One answer. Each is a form, so it works before the page's script does. */
export function Answer({ token, name, value, onSubmit, children }: { token: string; name: string; value: string; onSubmit: (event: React.FormEvent) => void; children: React.ReactNode }) {
  return (
    <form method="post" action="/api/connect/start" onSubmit={onSubmit}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name={name} value={value} />
      {children}
    </form>
  );
}

/** The first thing a colleague invited in Slack sees. What they say decides which tools come first. */
export function RoleView({ token, personName, orgName, failed }: Invitee & { /** The last answer was not saved. */ failed: boolean }) {
  const { t } = useLocale();
  const { starting, submitting } = useStartOnce();
  return (
    <InviteePage personName={personName} orgName={orgName}>
      <main className="flex-1 px-5 pt-6 pb-8">
        <h1 className="text-2.5xl font-semibold tracking-tight text-balance">{t("connectRole")}</h1>
        <p className="mt-1 text-md text-muted-foreground">{t("connectRoleAbout")}</p>
        {failed ? <div role="alert" className="mt-4"><Notice>{t("connectRoleFailed")}</Notice></div> : null}
        <ul className={cn(cardClass, "mt-5 divide-y divide-border")}>
          {DEPARTMENTS.map((department) => (
            <li key={department}>
              <Answer token={token} name="department" value={department} onSubmit={submitting(department)}>
                <button
                  type="submit"
                  disabled={starting !== null}
                  aria-busy={starting === department}
                  className="flex min-h-16 w-full cursor-pointer items-center gap-3 px-4 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
                >
                  <DepartmentMark department={department} />
                  <span className="min-w-0 flex-1 text-lg font-semibold">{t(DEPARTMENT_NAME[department])}</span>
                  {starting === department
                    ? <LoaderCircle aria-hidden className="size-5 shrink-0 animate-spin text-primary motion-reduce:animate-none" />
                    : <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />}
                </button>
              </Answer>
            </li>
          ))}
        </ul>
      </main>
      <footer className="space-y-2 px-5 pt-3 pb-4">
        <Answer token={token} name="department" value="skip" onSubmit={submitting("skip")}>
          <Button type="submit" variant="secondary" disabled={starting !== null} aria-busy={starting === "skip"} className={ctaClass}>
            {starting === "skip" ? <LoaderCircle aria-hidden className="size-5 animate-spin motion-reduce:animate-none" /> : null}
            {t("startSkip")}
          </Button>
        </Answer>
        <Answer token={token} name="messages" value="stop" onSubmit={submitting("stop")}>
          <button type="submit" disabled={starting !== null} className={plainCtaClass}>{t("connectRoleStop")}</button>
        </Answer>
      </footer>
    </InviteePage>
  );
}

/** Waka no longer writes to them by itself. */
export function StoppedView({ token, personName, orgName, slackUrl }: Invitee & { slackUrl: string | null }) {
  const { t } = useLocale();
  const { starting, submitting } = useStartOnce();
  return (
    <InviteePage personName={personName} orgName={orgName}>
      <main className="flex flex-1 flex-col justify-center px-5 py-8">
        <h1 className="text-2.5xl font-semibold tracking-tight text-balance">{t("connectStopped")}</h1>
        <p className="mt-1 text-md text-muted-foreground">{t("connectStoppedAbout")}</p>
      </main>
      <footer className="space-y-2 px-5 pt-3 pb-4">
        {slackUrl ? <a href={slackUrl} className={cn(buttonVariants(), ctaClass)}>{t("connectStoppedBack")}</a> : null}
        <Answer token={token} name="messages" value="resume" onSubmit={submitting("resume")}>
          <button type="submit" disabled={starting !== null} className={plainCtaClass}>{t("connectStoppedUndo")}</button>
        </Answer>
      </footer>
    </InviteePage>
  );
}
