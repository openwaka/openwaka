"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { ManagedSkillView } from "@/components/managed-skill-view";
import { PluginSkillOverview } from "@/components/plugin-skill-overview";
import { PageLoadError } from "@/components/page-header";
import { SkillFile } from "@/components/skill-file";
import { SkillSubmissionView } from "@/components/skill-submission";
import { useSkillsWorkspace } from "@/components/skills-workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useLocale } from "@/lib/i18n";
import { resolveSkillFile } from "@/lib/skills-model";
import { decodeSkillName, useSkillDetail, useSkillsList } from "@/lib/use-skills";

/** One skill of the team: its file, picked by `?file=` (`SKILL.md` when there is none), with the info popover and, for an admin, the editor. */
export function SkillDetailView({ rawName }: { rawName: string }) {
  const name = decodeSkillName(rawName);
  const searchParams = useSearchParams();
  const submission = searchParams?.get("submission");
  if (submission) return <SkillSubmissionView key={submission} id={submission} name={name} />;
  if (searchParams?.get("source") === "plugin") {
    return <PluginSkillOverview name={name} installation={searchParams.get("installation")} />;
  }
  return searchParams?.get("source") === "managed"
    ? <ManagedSkillView key={name} name={name} requestedFile={searchParams.get("file")} />
    : <TeamSkillView name={name} requestedFile={searchParams?.get("file")} />;
}

function TeamSkillView({ name, requestedFile }: { name: string; requestedFile?: string | null }) {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { skillOverview, isAdmin } = useSkillsWorkspace();
  const { state, reload } = useSkillDetail(name);
  const { state: list } = useSkillsList();

  if (state.status === "loading") {
    return (
      <div aria-busy="true" className="space-y-4 px-4 py-6 sm:px-8">
        <Skeleton className="h-3.5 w-64" />
        <Skeleton className="h-7 w-72" />
        <Skeleton className="h-4 w-96 max-w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (state.status === "error") {
    if (state.error === "not_found") {
      return (
        <div className="px-4 py-10 sm:px-8">
          <div className="mx-auto flex max-w-xl flex-col items-center gap-3 rounded-xl border border-border bg-card px-4 py-12 text-center">
            <p className="text-sm font-medium text-foreground">{t("skillsDetailNotFound")}</p>
            <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/skills" />}>
              {t("skillsDetailBack")}
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div className="px-4 py-6 sm:px-8">
        <PageLoadError error={state.error} onRetry={reload} />
      </div>
    );
  }

  const skill = state.data;
  const path = resolveSkillFile(
    skill.files.map((file) => file.path),
    requestedFile,
  );
  const file = skill.files.find((entry) => entry.path === path) ?? { path, size: 0 };
  const shadowing = list.status === "ready" && list.data.managed.some((entry) => entry.name === name && entry.shadowed);
  // The overview and the direct link to SKILL.md share a file but have different editors.
  const key = JSON.stringify([orgId, skill.name, path, skillOverview, isAdmin]);
  return <SkillFile shadowing={shadowing} key={key} skill={skill} file={file} />;
}
