"use client";

import * as React from "react";
import { ArrowUpRight, ChevronRight, Clock, Copy } from "lucide-react";
import { toast } from "sonner";

import { TeamsAppLink } from "@/components/teams-card";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { useLocale, type Locale, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const ADMIN_CENTER = "https://admin.teams.microsoft.com/policies/manage-apps";
const DOCS_LOCALE: Record<Locale, string> = { en: "en-us", zh: "zh-cn", de: "de-de", "pt-BR": "pt-br" };
const docsUrl = (locale: Locale, page: "upload-custom-apps" | "install-teams-apps") => `https://learn.microsoft.com/${DOCS_LOCALE[locale]}/microsoftteams/${page}`;

/** `**name**` in these texts is a button in Microsoft's admin center, or the point of the line. */
function Marked({ text }: { text: string }) {
  return text.split("**").map((part, index) => index % 2 ? <strong key={index} className="font-medium text-foreground">{part}</strong> : part);
}

type StepText = { title: TranslationKey; how: TranslationKey; skip?: TranslationKey; wait: TranslationKey; docs: TranslationKey; page: Parameters<typeof docsUrl>[1] };
const UPLOAD: StepText = { title: "teamsStepUpload", how: "teamsStepUploadHow", wait: "teamsStepUploadWait", docs: "teamsStepUploadDocs", page: "upload-custom-apps" };
const EVERYONE: StepText = {
  title: "teamsStepEveryone", how: "teamsStepEveryoneHow", skip: "teamsStepEveryoneSkip", wait: "teamsStepEveryoneWait", docs: "teamsStepEveryoneDocs", page: "install-teams-apps",
};

function Step({ number, title, badge, action, children }: { number?: number; title: string; badge?: string; action: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 py-4">
      {number ? <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">{number}</span> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-start sm:gap-6">
        <div className="min-w-0 flex-1 space-y-2 text-muted-foreground">
          <p className="flex min-h-6 flex-wrap items-center gap-2 text-sm font-semibold text-foreground">{title}{badge ? <Badge variant="secondary">{badge}</Badge> : null}</p>
          {children}
        </div>
        <div className="shrink-0 *:w-full sm:*:w-auto">{action}</div>
      </div>
    </li>
  );
}

/** A step done in Microsoft's admin center. Waka cannot see whether it is done, so it never shows as done. */
function AdminCenterStep({ number, step }: { number?: number; step: StepText }) {
  const { t, locale } = useLocale();
  return (
    <Step number={number} title={t(step.title)} badge={step.skip ? t("teamsStepOptional") : undefined} action={(
      <a href={ADMIN_CENTER} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "sm", variant: "outline" })}>
        {t("teamsAdminCenter")}<ArrowUpRight aria-hidden data-icon="inline-end" />
      </a>
    )}>
      <p><Marked text={t(step.how)} /></p>
      {step.skip ? <p><Marked text={t(step.skip)} /></p> : null}
      <p className="flex gap-1.5"><Clock aria-hidden className="mt-0.5 size-3.5 shrink-0" /><span><Marked text={t(step.wait)} /></span></p>
      <a href={docsUrl(locale, step.page)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-foreground underline underline-offset-2">
        {t(step.docs)}<ArrowUpRight aria-hidden className="size-3.5" />
      </a>
    </Step>
  );
}

/** For a Waka admin who does not run Teams: the same steps as text to send on. */
function HandOver({ steps }: { steps: StepText[] }) {
  const { t, locale } = useLocale();
  const all = steps.length > 1;
  function copy() {
    const lines = steps.flatMap((step, index) => [
      `${all ? `${index + 2}. ` : ""}${t(step.title)}${step.skip ? ` (${t("teamsStepOptional")})` : ""}: ${ADMIN_CENTER}`,
      ...[t(step.how), ...(step.skip ? [t(step.skip)] : []), t(step.wait), `${t(step.docs)}: ${docsUrl(locale, step.page)}`].map((line) => `   ${line.replaceAll("**", "")}`),
    ]);
    const text = [t(all ? "teamsCopyIntro" : "teamsCopyIntroEveryone"), "", ...(all ? [`1. ${t("teamsCopyPackage")}`] : []), ...lines].join("\n");
    navigator.clipboard.writeText(text).then(() => toast.success(t("teamsCopied")), () => toast.error(t("teamsCopyFailed")));
  }
  return (
    <div className="flex flex-col gap-3 py-4 text-muted-foreground sm:flex-row sm:items-center sm:gap-6">
      <p className="min-w-0 flex-1"><Marked text={t(all ? "teamsHandOver" : "teamsHandOverStep")} /></p>
      <Button size="sm" variant="outline" onClick={copy}><Copy aria-hidden data-icon="inline-start" />{t("teamsCopySteps")}</Button>
    </div>
  );
}

/** From the package to Waka in everyone's Teams, for a team that uploads the package itself. */
export function TeamsInstallSteps({ orgId, onDownload, className }: { orgId: string; onDownload?(): void; className?: string }) {
  const { t } = useLocale();
  return (
    <div className={cn("text-2sm", className)}>
      <div className="space-y-1 pb-4">
        <h3 className="text-md font-semibold text-foreground">{t("teamsStepsTitle")}</h3>
        <p className="text-muted-foreground">{t("teamsStepsHint")}</p>
      </div>
      <div className="divide-y divide-border border-t border-border">
        <ol className="divide-y divide-border">
          <Step number={1} title={t("teamsStepDownload")} action={<TeamsAppLink orgId={orgId} storeUrl={null} onClick={onDownload} className={buttonVariants({ size: "sm" })} />}>
            <p>{t("teamsStepDownloadHint")}</p>
          </Step>
          <AdminCenterStep number={2} step={UPLOAD} />
          <AdminCenterStep number={3} step={EVERYONE} />
        </ol>
        <HandOver steps={[UPLOAD, EVERYONE]} />
        <p role="status" className="pt-4 text-muted-foreground"><Marked text={t("teamsStepsStatus")} /></p>
      </div>
    </div>
  );
}

/** Once someone has the app: how the rest of the organization gets it. */
export function TeamsInstallForEveryone({ className }: { className?: string }) {
  const { t } = useLocale();
  return (
    <details className={cn("group text-2sm", className)}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-2 text-sm text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 transition-transform duration-150 group-open:rotate-90" />{t("teamsEveryoneSummary")}
      </summary>
      <div className="mt-3 divide-y divide-border border-t border-border">
        <ul><AdminCenterStep step={EVERYONE} /></ul>
        <HandOver steps={[EVERYONE]} />
      </div>
    </details>
  );
}
