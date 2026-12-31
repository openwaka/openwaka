"use client";

import * as React from "react";
import Link from "next/link";
import { useSWRConfig } from "swr";
import { ChevronDown, ChevronRight, FileText, GraduationCap, MessageSquareText, Plus, Upload, UserRound } from "lucide-react";
import { openCatalogItem, useCatalogSearch } from "@/lib/analytics/catalog-interactions";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { MyPendingSubmission } from "@/lib/api/skill-submission-types";
import { useLocale } from "@/lib/i18n";
import { orgResources, useInvalidateSkills, useOrgResource } from "@/lib/org-data";
import { PLAYBOOK_CATEGORIES, PLAYBOOK_CATEGORY_COPY } from "@/lib/skill-categories";
import { directorySkills, findSkills, type DirectorySkill } from "@/lib/skill-directory";
import { SKILL_REVIEW_COPY, skillSubmissionPath, submitterName } from "@/lib/skill-review-copy";
import { skillChatHref, skillTitle, type ConnectedSkillChannel } from "@/lib/skill-showcase";
import { useConnectedSkillChannels } from "@/lib/use-connected-channels";
import { skillHref, teamSkillFileHref, useSkillsList, useSkillSubmissions } from "@/lib/use-skills";
import { SectionCount } from "./connector-shared";
import { PageHeader, PageLoadError, SearchInput } from "./page-header";
import { usePluginCatalog } from "./plugin-catalog";
import { MySkillDraftDialog } from "./my-skill-draft-dialog";
import { SkillChannelLinks } from "./skill-channel-links";
import { useSkillsWorkspace } from "./skills-workspace";
import { Badge } from "./ui/badge";
import { Button, buttonVariants } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Skeleton } from "./ui/skeleton";
import { useWorkbenchOrg } from "./workbench-state";

function Actions() {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { isAdmin, openUpload } = useSkillsWorkspace();
  return <div className="flex flex-col-reverse gap-2 sm:flex-row">
    <Link href="/skills?tab=preferences" className={buttonVariants({ variant: "outline" })}
      onNavigate={() => trackProductEvent("waka_preferences_opened", { origin: "skills", org_id: orgId })}>
      <UserRound aria-hidden />{t("prefTab")}
    </Link>
    {isAdmin && <DropdownMenu>
      <DropdownMenuTrigger render={<Button />}><Plus aria-hidden />{t("skillsListAdd")}<ChevronDown aria-hidden /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-(--available-width)">
        <DropdownMenuItem className="items-start py-3" render={<Link href={"/chat?prompt=" + encodeURIComponent(t("skillsChatPrompt"))} />}>
          <MessageSquareText aria-hidden className="mt-0.5" />
          <span>{t("skillsTeachChatBtn")}<span className="mt-1 block text-xs text-muted-foreground">{t("skillsTeachChatBody")}</span></span>
        </DropdownMenuItem>
        <DropdownMenuItem className="items-start py-3" onClick={openUpload}>
          <Upload aria-hidden className="mt-0.5" />
          <span>{t("skillsUpload")}<span className="mt-1 block text-xs text-muted-foreground">{t("skillsTeachUploadBody")}</span></span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
  </div>;
}

type Option = { value: string; label: string; count?: number };

function Filter({ label, options, value, change }: {
  label: string; options: Option[]; value: string; change: (next: string) => void;
}) {
  return <>
    <div role="group" aria-label={label} className="hidden flex-wrap gap-1 rounded-lg bg-muted p-1 text-sm md:inline-flex">
      {options.map(option => <button key={option.value} type="button" aria-pressed={option.value === value}
        className="rounded-md px-3 py-1 font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
        onClick={() => change(option.value)}>
        {option.label}{option.count !== undefined && <span className="ml-1.5 text-xs tabular-nums">{option.count}</span>}
      </button>)}
    </div>
    <label className="flex h-10 w-full items-center gap-2 rounded-lg border bg-background px-3 text-sm md:hidden">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <select aria-label={label} className="h-full min-w-0 flex-1 bg-transparent" value={value} onChange={e => change(e.target.value)}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  </>;
}

function SkillRow({ skill, channels, onOpen }: {
  skill: DirectorySkill; channels: readonly ConnectedSkillChannel[]; onOpen: () => void;
}) {
  const { t } = useLocale();
  const { card, plugin, name, reads } = skill;
  const href = plugin ? "/connector?plugin=" + encodeURIComponent(plugin.id) : skillHref(name, undefined, !!card);
  const prompt = card?.prompts[0];
  return <li className="px-3 py-3">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Link className="group flex min-w-0 flex-1 basis-52 items-center gap-3 rounded-md" href={href} prefetch={false} onNavigate={onOpen}>
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border text-muted-foreground"><GraduationCap aria-hidden className="size-4" /></span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium group-hover:underline">{skill.title}</span>
            {!skill.enabled && <Badge variant="secondary">{t("skillsOffBadge")}</Badge>}
            {card?.shadowed && <Badge variant="outline">{t("skillsShadowedBadge")}</Badge>}
          </span>
          {plugin && <span className="block text-xs text-muted-foreground">{plugin.name}</span>}
          <span className="line-clamp-2 text-2sm text-muted-foreground">{card?.tagline ?? skill.description}</span>
          {reads !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{t("skillsListReads", { count: reads })}</span>}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground md:hidden" aria-hidden />
      </Link>
      {card?.shadowed ? <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={skillHref(name)}>
        {t("skillsOpenTeamVersion")}
      </Link> : card?.enabled && <div className="flex flex-wrap items-center gap-1.5">
        <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={skillChatHref(name, prompt)}
          onClick={() => trackProductEvent("waka_skill_selected", { origin: "skill_card", source_kind: "managed" })}>
          {t("skillsRunPrompt")}
        </Link>
        <SkillChannelLinks channels={channels} name={name} prompt={prompt} source="managed" origin="skill_card" />
      </div>}
    </div>
    {skill.paths.map(path => <Link key={path} href={card ? skillHref(name, path, true) : teamSkillFileHref(name, path)} onNavigate={onOpen} prefetch={false}
      className="ml-12 flex items-center gap-1.5 rounded py-1.5 text-2sm text-primary hover:underline [overflow-wrap:anywhere]">
      <FileText className="size-3.5 shrink-0" aria-hidden />{path}
    </Link>)}
  </li>;
}

function Section({ title, count, filter, children }: {
  title: string; count: number; filter?: React.ReactNode; children: React.ReactNode;
}) {
  const id = React.useId();
  return <section aria-labelledby={id} className="space-y-2">
    <div className="flex items-center gap-2"><h2 id={id} className="font-semibold">{title}</h2><SectionCount count={count} /></div>
    {filter}
    <ul className="divide-y rounded-xl border bg-card text-sm">{children}</ul>
  </section>;
}

function MySubmissions({ orgId, team }: { orgId: string; team: DirectorySkill[] }) {
  const { t, locale } = useLocale();
  const [selected, setSelected] = React.useState<MyPendingSubmission | null>(null);
  const { data, error, reload } = useOrgResource(orgResources.mySkillSubmissions(orgId), {
    revalidateOnFocus: true, focusThrottleInterval: 0, dedupingInterval: 0,
    refreshInterval: list => selected && Array.isArray(list?.submissions) &&
      list.submissions.some(item => item.id === selected.id) ? 5000 : 0,
  });
  const invalidateSkills = useInvalidateSkills();
  const { cache, mutate } = useSWRConfig();
  const drafts = data?.submissions as MyPendingSubmission[] | undefined;
  // A response can finish after the page unmounts. Keep what the author actually saw separate
  // from the latest response, in the same account and team cache. Never retain file contents.
  React.useEffect(() => {
    if (error || !drafts) return;
    const key = "shown-skill-submissions:" + orgId;
    const previous: Pick<MyPendingSubmission, "id" | "name">[] = cache.get(key)?.data ?? [];
    const pending = new Set(drafts.map(draft => draft.id));
    const removed = previous.filter(draft => !pending.has(draft.id));
    void mutate(key, drafts.map(({ id, name }) => ({ id, name })), { revalidate: false });
    if (removed.length) void invalidateSkills(orgId, removed.map(draft => draft.name), { clearDetail: true });
  }, [drafts, error, orgId, invalidateSkills, cache, mutate]);
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" });
  return <>
    {error ? <PageLoadError error={error} onRetry={reload} /> : drafts && drafts.length > 0 && (
      <Section title={t("skillsMySubmissions")} count={drafts.length}>
        {drafts.map((draft, index) => <li key={draft.id} className="flex flex-wrap items-center gap-3 p-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border text-muted-foreground max-sm:hidden">
            <GraduationCap aria-hidden className="size-4" />
          </span>
          <div className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere] max-sm:basis-full">
            <p className="font-medium">{skillTitle(draft.name, "team", locale)}</p>
            <p className="text-xs text-muted-foreground">
              {team.some(skill => skill.name === draft.name) && <>{t("skillsMyUpdate")} · </>}
              <time dateTime={draft.submittedAt}>{date.format(new Date(draft.submittedAt))}</time>
            </p>
          </div>
          <Badge variant="warning">{t("skillsMyDraftPending")}</Badge>
          <Button className="max-sm:ml-auto" variant="outline" size="sm" onClick={() => {
            setSelected(draft);
            openCatalogItem("skills", index, "skill_draft", orgId);
          }}>{t("skillsViewDraft")}</Button>
        </li>)}
      </Section>
    )}
    {selected && <MySkillDraftDialog key={selected.id} orgId={orgId} draft={selected}
      pending={!error && !!drafts?.some(item => item.id === selected.id)} error={error}
      reload={reload} close={() => setSelected(null)} />}
  </>;
}

export function SkillDirectory() {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { isAdmin } = useSkillsWorkspace();
  const { state, reload } = useSkillsList();
  const catalog = usePluginCatalog(orgId, "");
  const channels = useConnectedSkillChannels();
  const submissions = useSkillSubmissions(isAdmin);
  const [source, setSource] = React.useState("all");
  const [category, setCategory] = React.useState("all");
  const [query, setQuery] = React.useState("");
  const needle = query.trim();
  const sources = [
    { value: "all", label: t("skillsGalleryAll") }, { value: "team", label: t("skillsTeamBadge") },
    { value: "plugins", label: t("skillsListPlugins") }, { value: "managed", label: t("skillsListBuiltIn") },
  ];
  const show = (key: string) => source === "all" || source === key;
  const data = state.status === "ready" ? state.data : undefined;
  const skills = React.useMemo(() => directorySkills(data ?? { skills: [], managed: [], recent: [] },
    catalog.items ?? [], locale, isAdmin), [data, catalog.items, locale, isAdmin]);
  const team = show("team") ? findSkills(skills.team, needle) : [];
  const plugins = show("plugins") ? findSkills(skills.plugins, needle) : [];
  const builtIn = show("managed") ? findSkills(skills.managed, needle) : [];
  const categories = [
    { value: "all", label: t("skillsGalleryAll"), count: builtIn.length },
    ...PLAYBOOK_CATEGORIES.map(value => ({ value, label: PLAYBOOK_CATEGORY_COPY[value][locale].label,
      count: builtIn.filter(s => s.card?.category === value).length })).filter(item => item.count),
  ];
  const active = categories.some(item => item.value === category) ? category : "all";
  const managed = active === "all" ? builtIn : builtIn.filter(s => s.card?.category === active);
  const count = team.length + plugins.length + managed.length;
  const filter = active !== "all" ? active : source !== "all" ? source : null;
  const ready = (source === "plugins" || !!data) && (!show("plugins") || !!catalog.items);
  useCatalogSearch("skills", orgId, needle, filter, ready ? count : null);
  const rows = (items: DirectorySkill[], offset: number) => items.map((skill, index) =>
    <SkillRow key={JSON.stringify([skill.plugin?.id, skill.name])} skill={skill} channels={channels}
      onOpen={() => openCatalogItem("skills", offset + index, filter || needle ? "search" : "browse", orgId)} />);

  return <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-4 pt-5 pb-12 sm:px-8 md:pt-12">
    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
      <PageHeader title={t("skillsTitle")} description={t("skillsListLead")} />
      <Actions />
    </div>
    <div className="flex flex-col-reverse gap-3 md:flex-row md:items-start md:justify-between">
      <Filter label={t("skillsListFilter")} value={source} options={sources} change={next => { setSource(next); setCategory("all"); }} />
      <SearchInput wrapperClassName="shrink-0 sm:w-full md:w-64" value={query} placeholder={t("skillsSearchPlaceholder")}
        onChange={e => { setQuery(e.target.value); setCategory("all"); }} />
    </div>
    {!isAdmin && orgId && show("team") && !needle && <MySubmissions key={orgId} orgId={orgId} team={team} />}
    {isAdmin && show("team") && !needle && submissions.length > 0 && <Section title={SKILL_REVIEW_COPY[locale].waiting} count={submissions.length}>
      {submissions.map(item => <li key={item.id}>
        <Link href={skillSubmissionPath(item)} className="flex items-center gap-3 rounded-lg p-3 hover:bg-muted/50">
          <GraduationCap aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="block font-medium">{skillTitle(item.name, "team", locale)}</span>
            <span className="block text-xs text-muted-foreground">{submitterName(item, locale)}</span>
          </span>
          <ChevronRight className="size-4" aria-hidden />
        </Link>
      </li>)}
    </Section>}
    {source !== "plugins" && state.status === "error" && <PageLoadError error={state.error} onRetry={reload} />}
    {needle && ready && count > 0 && <p role="status" className="text-sm text-muted-foreground">{t("skillsListResults", { count })}</p>}
    {source !== "plugins" && state.status === "loading" && <Skeleton aria-busy="true" className="h-32" />}
    {team.length > 0 && <Section title={t("skillsRoot")} count={team.length}>{rows(team, 0)}</Section>}
    {show("plugins") && catalog.items === undefined && <Skeleton aria-busy="true" className="h-20" />}
    {show("plugins") && catalog.items === null && <PageLoadError message={t("pluginLoadFailed")} onRetry={catalog.reload} />}
    {plugins.length > 0 && <Section title={t("skillsListPlugins")} count={plugins.length}>{rows(plugins, team.length)}</Section>}
    {managed.length > 0 && <Section title={t("skillsListBuiltIn")} count={managed.length}
      filter={!needle && categories.length > 1 && <Filter label={t("skillsListCategory")} options={categories} value={active} change={setCategory} />}>
      {rows(managed, team.length + plugins.length)}
    </Section>}
    {ready && count === 0 && <p role="status" className="text-sm text-muted-foreground">{t(needle ? "skillsTreeNoMatch" : "skillsGalleryEmptyCategory")}</p>}
  </div>;
}
