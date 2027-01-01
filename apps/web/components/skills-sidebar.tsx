"use client";

import { useWorkbenchOrg } from "@/components/workbench-state";
import { openCatalogItem, useCatalogSearch } from "@/lib/analytics/catalog-interactions";
import { trackProductEvent } from "@/lib/analytics/product-client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronLeft, ChevronRight, Upload, UserRound } from "lucide-react";
import { cn } from "cn";

import { SearchInput } from "@/components/page-header";
import { useNavRows } from "@/components/sidebar-rail";
import { useOpenSkillFile, useSkillsWorkspace } from "@/components/skills-workspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import type { SkillSubmissionSummary } from "@/lib/api/skill-submission-types";
import { loadReasonKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { SKILL_REVIEW_COPY, skillSubmissionPath, submitterName } from "@/lib/skill-review-copy";
import { isGalleryManagedSkill, skillCommandText, skillTitle } from "@/lib/skill-showcase";
import { filterSkillTree, resolveSkillFile } from "@/lib/skills-model";
import { skillHref, skillNameFromPath, teamSkillFileHref, useSkillsList, useSkillSubmissions } from "@/lib/use-skills";

/**
 * What the shell shows on the Skills pages in place of the main navigation, or beside a narrow sidebar: the title (in place of
 * the navigation it is the way back to it), a search box, the upload row (admins),
 * the member's own preferences and the tree of the team's skills with their files (one flat list of paths per skill).
 * Reads `?file=` from the URL, so it must sit inside a Suspense boundary.
 */
export function SkillsSidebarContent() {
  const { t, locale } = useLocale();
  const pathname = usePathname() ?? "";
  const searchParams = useSearchParams();
  const { setOpenMobile } = useSidebar();
  const rows = useNavRows();
  const workspace = useSkillsWorkspace();
  const { state } = useSkillsList();
  const [query, setQuery] = React.useState("");

  const skills = state.status === "ready" ? state.data.skills.map((skill) => ({ ...skill, title: skillTitle(skill.name, "team", locale) })) : [];
  const currentName = skillNameFromPath(pathname);
  const managedSkills = state.status === "ready"
    ? state.data.managed.filter((skill) => isGalleryManagedSkill(skill.name)).map((skill) => ({ ...skill, title: skillTitle(skill.name, "managed", locale), paths: skill.files }))
    : [];
  const managedOpen = searchParams?.get("source") === "managed";
  const currentSkill = (managedOpen ? managedSkills : skills).find((skill) => skill.name === currentName);
  const currentFile = currentSkill ? resolveSkillFile(currentSkill.paths, searchParams?.get("file")) : null;
  const { orgId } = useWorkbenchOrg();
  const teamEntries = filterSkillTree(skills, query);
  const managedEntries = filterSkillTree(managedSkills, query);
  useCatalogSearch("skills", orgId, query.trim(), null, state.status === "ready" ? teamEntries.length + managedEntries.length : null);
  const onPreferences = pathname === "/skills" && searchParams?.get("tab") === "preferences";
  const submissions = useSkillSubmissions(workspace.isAdmin);
  const openSubmission = searchParams?.get("submission");

  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 pt-3 pb-4 [&_svg]:stroke-[1.7]">
      {rows ? (
        <button
          type="button"
          onClick={() => workspace.confirmLeave(workspace.showMainNav)}
          className="flex min-h-10 items-center gap-2 rounded-md px-2 text-left text-md font-semibold text-foreground outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11"
        >
          <ChevronLeft className="size-[18px] shrink-0 text-foreground/80" aria-hidden />
          {t("skillsTitle")}
        </button>
      ) : <div className="flex h-10 shrink-0 items-center px-2 text-md font-semibold text-foreground">{t("skillsTitle")}</div>}

      <SearchInput
        wrapperClassName="mt-2 mb-3 sm:w-full"
        placeholder={t("skillsSearchPlaceholder")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />

      <SidebarMenu className="gap-0.5">
        {workspace.isAdmin ? (
          <SidebarMenuItem>
            <SidebarMenuButton
              className="gap-2 px-2 max-md:h-11"
              onClick={() => {
                setOpenMobile(false);
                workspace.openUpload();
              }}
            >
              <Upload />
              <span>{t("skillsUpload")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ) : null}
        <SidebarMenuItem>
          <SidebarMenuButton
            className="gap-2 px-2 max-md:h-11"
            render={
              <Link
                href="/skills?tab=preferences"
                onClick={() => setOpenMobile(false)}
                onNavigate={() => {
                  if (!onPreferences) trackProductEvent("waka_preferences_opened", { origin: "skills", org_id: orgId });
                }}
              />
            }
            isActive={onPreferences}
            aria-current={onPreferences ? "page" : undefined}
          >
            <UserRound />
            <span>{t("prefTab")}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>

      {submissions.length ? <SubmissionList submissions={submissions} current={openSubmission} onNavigate={() => setOpenMobile(false)} /> : null}
      {query.trim() && skills.length + managedSkills.length > 0 && teamEntries.length + managedEntries.length === 0 ? (
        <div className="mt-5 flex flex-col items-start gap-2 px-2">
          <p role="status" className="text-2sm text-muted-foreground">{t("skillsTreeNoMatch")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setQuery("")}>{t("clear")}</Button>
        </div>
      ) : null}
      <SkillTree
        status={state.status}
        error={state.status === "error" ? state.error : null}
        entries={teamEntries}
        skills={skills}
        query={query}
        currentName={managedOpen || openSubmission ? null : currentName}
        currentFile={currentFile}
        onNavigate={() => setOpenMobile(false)}
      />
      {managedSkills.length ? (
        <SkillTree
          managed
          status={state.status}
          error={null}
          entries={managedEntries}
          offset={teamEntries.length}
          skills={managedSkills}
          query={query}
          currentName={managedOpen ? currentName : null}
          currentFile={currentFile}
          onNavigate={() => setOpenMobile(false)}
        />
      ) : null}
    </div>
  );
}

/** Members' drafts waiting for an admin, oldest first. */
function SubmissionList({ submissions, current, onNavigate }: { submissions: SkillSubmissionSummary[]; current?: string | null; onNavigate: () => void }) {
  const { locale } = useLocale();
  const labelId = React.useId();
  return (
    <div className="mt-5 flex flex-col gap-0.5">
      <div className="flex min-h-8 items-center justify-between px-2">
        <span id={labelId} className="text-2sm font-medium text-muted-foreground">{SKILL_REVIEW_COPY[locale].waiting}</span>
        <span className="text-2sm text-muted-foreground tabular-nums">{submissions.length}</span>
      </div>
      <ul aria-labelledby={labelId} className="flex flex-col gap-0.5">
        {submissions.map((submission) => (
          <li key={submission.id}>
            <Link
              href={skillSubmissionPath(submission)}
              title={submission.description}
              aria-current={submission.id === current ? "page" : undefined}
              onClick={onNavigate}
              className={cn(
                "flex min-h-9 items-center rounded-md px-2 text-sm text-sidebar-foreground outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11",
                submission.id === current && "bg-sidebar-accent font-medium text-foreground hover:bg-sidebar-accent",
              )}
            >
              <span className="min-w-0 truncate">{skillTitle(submission.name, "team", locale)}</span>
              <span className="ml-auto max-w-24 shrink-0 truncate pl-2 text-xs font-normal text-muted-foreground">{submitterName(submission, locale)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

type TreeSkill = { name: string; title: string; description: string; paths: string[]; enabled: boolean };

function SkillTree({
  managed = false,
  entries,
  offset = 0,
  status,
  error,
  skills,
  query,
  currentName,
  currentFile,
  onNavigate,
}: {
  entries: ReturnType<typeof filterSkillTree>;
  offset?: number;
  managed?: boolean;
  status: "loading" | "ready" | "error";
  error: string | null;
  skills: TreeSkill[];
  query: string;
  currentName: string | null;
  currentFile: string | null;
  onNavigate: () => void;
}) {
  const { t } = useLocale();
  const workspace = useSkillsWorkspace();
  const openFile = useOpenSkillFile();
  const { orgId, pluginPreview } = useWorkbenchOrg();
  const off = React.useMemo(() => new Set(skills.filter((skill) => skill.enabled === false).map((skill) => skill.name)), [skills]);
  // A skill the person opened or closed by hand; every other skill is open while it is the current one or a search is on.
  const [toggled, setToggled] = React.useState<Record<string, boolean>>({});
  const treeRef = React.useRef<HTMLUListElement>(null);
  const isOpen = (entry: { name: string; searching: boolean }) => toggled[entry.name] ?? (entry.searching || entry.name === currentName);

  const labelId = React.useId();
  const rootLabel = (
    <div className="flex min-h-8 items-center justify-between px-2">
      <span id={labelId} className="text-2sm font-medium text-muted-foreground">
        {t(managed ? "skillsManagedRoot" : "skillsRoot")}
      </span>
      {status === "ready" ? (
        <span className="text-2sm text-muted-foreground tabular-nums">{entries.length}</span>
      ) : null}
    </div>
  );

  if (status === "loading") {
    return (
      <div aria-busy="true" className="mt-5 space-y-2">
        {rootLabel}
        <Skeleton className="mx-2 h-3.5 w-3/4" />
        <Skeleton className="mx-2 h-3.5 w-1/2" />
        <Skeleton className="mx-2 h-3.5 w-2/3" />
      </div>
    );
  }
  if (status === "error") {
    return (
      <div className="mt-5 space-y-2">
        {rootLabel}
        <p className="px-2 text-xs text-muted-foreground">{t("pageLoadError", { reason: t(loadReasonKey(error)) })}</p>
      </div>
    );
  }
  if (skills.length === 0) {
    return (
      <div className="mt-5 space-y-2">
        {rootLabel}
        <p className="px-2 text-xs text-muted-foreground">{t("skillsEmptyTitle")}</p>
      </div>
    );
  }
  // Nothing here matches the search. The other list may.
  if (entries.length === 0) return null;

  // The one item in the tab order: the open file, else the open skill, else the first skill.
  const tabStop = currentFile && currentName && entries.some((entry) => entry.name === currentName && isOpen(entry) && entry.paths.includes(currentFile))
    ? `file:${currentName}:${currentFile}`
    : `skill:${entries.some((entry) => entry.name === currentName) ? currentName : entries[0]!.name}`;

  function openSkill(name: string, index: number) {
    workspace.confirmLeave(() => {
      setToggled((previous) => {
        const next = { ...previous };
        delete next[name];
        return next;
      });
      openFile(name, undefined, managed);
      openCatalogItem("skills", offset + index, query.trim() ? "search" : "browse", orgId);
      onNavigate();
    });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLUListElement>) {
    const items = Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index === -1) return;
    const item = items[index]!;
    const focus = (target: HTMLElement | undefined) => {
      if (!target) return;
      event.preventDefault();
      target.focus();
    };
    if (event.key === "ArrowDown") focus(items[index + 1]);
    else if (event.key === "ArrowUp") focus(items[index - 1]);
    else if (event.key === "Home") focus(items[0]);
    else if (event.key === "End") focus(items[items.length - 1]);
    else if (item.dataset.kind === "skill") {
      const name = item.dataset.skill!;
      const open = item.getAttribute("aria-expanded") === "true";
      if (event.key === "ArrowRight") {
        event.preventDefault();
        if (!open) setToggled((previous) => ({ ...previous, [name]: true }));
        else focus(items[index + 1]);
      } else if (event.key === "ArrowLeft" && open) {
        event.preventDefault();
        setToggled((previous) => ({ ...previous, [name]: false }));
      }
    } else if (event.key === "ArrowLeft") {
      focus(item.closest<HTMLElement>("li[data-skill]")?.querySelector<HTMLElement>('[data-kind="skill"]') ?? undefined);
    }
  }

  return (
    <div className="mt-5 flex flex-col gap-0.5">
      {rootLabel}
      <ul ref={treeRef} role="tree" aria-labelledby={labelId} onKeyDown={onKeyDown} className="flex flex-col gap-0.5">
        {entries.map((entry, index) => {
          const open = isOpen(entry);
          const current = entry.name === currentName;
          return (
            <li key={entry.name} role="none" data-skill={entry.name}>
              <button
                type="button"
                role="treeitem"
                aria-level={1}
                aria-expanded={open}
                aria-selected={current}
                data-kind="skill"
                data-skill={entry.name}
                tabIndex={tabStop === `skill:${entry.name}` ? 0 : -1}
                title={`${skillCommandText(entry.name)}\n${entry.description}`}
                onClick={() => {
                  if (current) setToggled((previous) => ({ ...previous, [entry.name]: !open }));
                  else openSkill(entry.name, index);
                }}
                className={cn(
                  "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-sidebar-foreground outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11",
                  current && "font-medium",
                )}
              >
                {open ? <ChevronDown className="mx-px size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <ChevronRight className="mx-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                <span className={cn("min-w-0 truncate", off.has(entry.name) && "text-muted-foreground")}>{entry.title}</span>
                {off.has(entry.name) ? (
                  <Badge variant="secondary" className="ml-auto font-normal text-muted-foreground">
                    {t("skillsOff")}
                  </Badge>
                ) : null}
              </button>
              {open ? (
                <ul role="group" className="mt-0.5 flex flex-col gap-0.5">
                  {entry.paths.map((path) => {
                    const selected = current && path === currentFile;
                    const slash = path.lastIndexOf("/");
                    return (
                      <li key={path} role="none">
                        <Link
                          href={pluginPreview && !managed ? teamSkillFileHref(entry.name, path) : skillHref(entry.name, path, managed)}
                          role="treeitem"
                          aria-level={2}
                          aria-selected={selected}
                          aria-current={selected ? "page" : undefined}
                          data-kind="file"
                          tabIndex={tabStop === `file:${entry.name}:${path}` ? 0 : -1}
                          onClick={(event) => {
                            onNavigate();
                            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                            if (window.location.pathname === skillHref(entry.name)) {
                              event.preventDefault();
                              openFile(entry.name, path, managed);
                            }
                          }}
                          className={cn(
                            "flex min-h-[34px] items-center rounded-md py-1 pr-2 pl-8 text-2sm text-foreground/80 outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:min-h-11",
                            selected && "bg-sidebar-accent font-medium text-foreground hover:bg-sidebar-accent",
                          )}
                        >
                          <span className="min-w-0 truncate">
                            {slash >= 0 ? <span className="font-normal text-muted-foreground">{path.slice(0, slash + 1)}</span> : null}
                            {path.slice(slash + 1)}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
