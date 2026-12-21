"use client";

import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { useSkillsList } from "@/lib/use-skills";

export default function AboutYouPage() {
  const { t } = useLocale();
  const { state, reload } = useSkillsList();
  if (state.status === "loading") return <Skeleton className="mx-auto mt-12 h-24 w-3/4 max-w-[680px]" />;
  if (state.status === "error") return <PageLoadError message={t("syncError", { error: t(errorCopyKey(state.error)) })} onRetry={reload} />;
  const { personal } = state.data;
  return (
    <article className="mx-auto w-full max-w-[760px] px-4 pt-7 pb-14 md:px-10 md:pt-12">
      <header className="space-y-3 border-b border-border pb-6">
        <div className="flex items-center gap-3">
          <h1 className="text-[28px] leading-tight font-semibold tracking-tight">{t("skillsAboutYou")}</h1>
          <Badge variant="secondary">{t("skillsOnlyYou")}</Badge>
        </div>
        <p className="leading-relaxed text-muted-foreground">{t(personal.exists ? "skillsPersonalLead" : "skillsPersonalEmpty")}</p>
      </header>
      {personal.exists ? <Markdown source={personal.instructions} variant="document" className="mt-7 [overflow-wrap:anywhere]" /> : null}
    </article>
  );
}
