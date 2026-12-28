"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { openCatalogItem, useCatalogSearch } from "@/lib/analytics/catalog-interactions";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, FileText, MessageSquareText, Upload } from "lucide-react";
import { cn } from "cn";

import { MyPreferences } from "@/components/my-preferences";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTabParam } from "@/hooks/use-tab-param";
import { PageLoadError } from "@/components/page-header";
import { SkillChannelLinks } from "@/components/skill-channel-links";
import { SkillVisualPreview } from "@/components/skill-visual-preview";
import { useSkillsWorkspace } from "@/components/skills-workspace";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { PLAYBOOK_CATEGORIES, PLAYBOOK_CATEGORY_COPY, type PlaybookCategory } from "@/lib/skill-categories";
import {
  isGalleryManagedSkill,
  showcaseForSkill,
  skillChatHref,
  sortShowcaseCards,
  type ConnectedSkillChannel,
  type SkillShowcaseCard,
} from "@/lib/skill-showcase";
import { useConnectedSkillChannels } from "@/lib/use-connected-channels";
import { skillHref, useSkillsList } from "@/lib/use-skills";

type CategoryFilter = "all" | PlaybookCategory;

/** The Skills home: an editorial Playbook Gallery with 1-click chat launch and admin creation/import actions. */
export function SkillsView() {
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const [tab, changeTab] = useTabParam("team");
  const personal = tab === "preferences";
  return (
    <Tabs value={personal ? "preferences" : "team"} onValueChange={value => {
      changeTab(value);
      if (value === "preferences") trackProductEvent("waka_preferences_opened", { origin: "skills", org_id: orgId });
    }} className="mx-auto w-full max-w-[980px] gap-6 px-4 pt-6 pb-12 md:px-10 md:pt-10">
      <TabsList>
        <TabsTrigger value="team">{t("skillsRoot")}</TabsTrigger>
        <TabsTrigger value="preferences">{t("prefTab")}</TabsTrigger>
      </TabsList>
      <TabsContent value="team"><TeamSkills /></TabsContent>
      <TabsContent value="preferences">
        {personal && orgId && <MyPreferences key={orgId} orgId={orgId} />}
      </TabsContent>
    </Tabs>
  );
}

function TeamSkills() {
  const { t, locale } = useLocale();
  const { state, reload } = useSkillsList();
  const { isAdmin, openUpload } = useSkillsWorkspace();
  const connectedChannels = useConnectedSkillChannels();
  const { orgId } = useWorkbenchOrg();
  const [category, setCategory] = React.useState<CategoryFilter>("all");

  const cards = React.useMemo<SkillShowcaseCard[]>(() => {
    if (state.status !== "ready") return [];
    // The gallery only lists Waka-provided playbooks; team skills live in the sidebar.
    const managedCards = state.data.managed
      .filter((skill) => isGalleryManagedSkill(skill.name))
      .map((skill) =>
        showcaseForSkill(
          {
            name: skill.name,
            description: skill.description,
            source: "managed",
            enabled: skill.enabled,
            shadowed: skill.shadowed,
            filesCount: skill.files.length,
          },
          locale,
        ),
      );
    return sortShowcaseCards(managedCards);
  }, [state, locale]);

  const availableCategories = React.useMemo<CategoryFilter[]>(() => {
    const present = new Set(cards.map((card) => card.category));
    return ["all", ...PLAYBOOK_CATEGORIES.filter((cat) => present.has(cat))];
  }, [cards]);

  const activeCategory = availableCategories.includes(category) ? category : "all";
  const visibleCards = activeCategory === "all" ? cards : cards.filter((card) => card.category === activeCategory);
  useCatalogSearch("skills", orgId, "", activeCategory === "all" ? null : activeCategory, state.status === "ready" ? visibleCards.length : null);

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <h1 className="text-2.5xl leading-tight font-semibold tracking-[-0.02em] text-foreground">
            {t("skillsHomeTitle")}
          </h1>
          <p className="max-w-[640px] text-sm leading-[1.65] text-muted-foreground">{t("skillsHomeLead")}</p>
        </div>
      </header>

      {isAdmin ? (
        <section aria-label={t("skillsTeachTitle")} className="grid gap-6 lg:grid-cols-2">
          <TeachCard title={t("skillsTeachChatBtn")} body={t("skillsTeachChatBody")} icon={<MessageSquareText aria-hidden />}
            href={"/chat?prompt=" + encodeURIComponent(t("skillsChatPrompt"))} />
          <TeachCard title={t("skillsUploadCard")} body={t("skillsTeachUploadBody")} icon={<Upload aria-hidden />}
            onClick={openUpload} />
        </section>
      ) : null}

      {isAdmin && state.status === "ready" && state.data.recent.length > 0 ? (
        <section aria-labelledby="recent-skills" className="flex flex-col gap-3">
          <h2 id="recent-skills" className="text-lg font-semibold">{t("skillsUsage")}</h2>
          <div className="flex flex-wrap gap-2">
            {state.data.recent.map(({ name, count }, index) => (
              <Link key={name} href={skillHref(name)} onNavigate={() => openCatalogItem("skills", index, "browse", orgId)}
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-w-full")}>
                <FileText aria-hidden /><span className="truncate">{name}</span>
                <Badge variant="secondary" className="tabular-nums">{count}</Badge>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {state.status === "error" ? (
        <PageLoadError message={t("syncError", { error: t(errorCopyKey(state.error)) })} onRetry={reload} />
      ) : null}

      {state.status === "loading" ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2" aria-busy="true">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-5 w-52" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <nav aria-label={t("skillsTitle")} className="-mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border">
            {availableCategories.map((cat) => {
              const selected = activeCategory === cat;
              const label = cat === "all" ? t("skillsGalleryAll") : PLAYBOOK_CATEGORY_COPY[cat][locale].label;
              const count = cat === "all" ? cards.length : cards.filter((card) => card.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setCategory(cat)}
                  className={cn(
                    "-mb-px border-b-2 pb-2 text-sm transition-colors",
                    selected
                      ? "border-primary font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                  <span className="ml-1.5 text-xs text-subtle-foreground tabular-nums">{count}</span>
                </button>
              );
            })}
          </nav>

          {visibleCards.length === 0 ? (
            <p className="rounded-xl border border-border bg-card px-5 py-10 text-center text-sm text-muted-foreground">
              {t("skillsGalleryEmptyCategory")}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {visibleCards.map((card, index) => (
                <PlaybookCard onOpen={() => openCatalogItem("skills", index, activeCategory === "all" ? "browse" : "search", orgId)} key={`${card.source}:${card.name}`} card={card} connectedChannels={connectedChannels} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function PlaybookCard({
  onOpen,
  card,
  connectedChannels,
}: {
  onOpen: () => void;
  card: SkillShowcaseCard;
  connectedChannels: readonly ConnectedSkillChannel[];
}) {
  const { t, locale } = useLocale();
  const detailUrl = skillHref(card.name, undefined, card.source === "managed");
  const primaryPrompt = card.prompts[0];
  const setupText = card.setup === "aisa"
    ? t("skillsSetupAisa")
    : card.setup === "ready"
      ? t("skillsSetupReady")
      : t("skillsSetupTeam");

  return (
    <div
      className={cn(
        "group flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card transition-colors hover:border-foreground/30",
        !card.enabled && "bg-sidebar/50 opacity-80",
      )}
    >
      <Link onNavigate={onOpen} href={detailUrl} tabIndex={-1} className="block focus:outline-none">
        <SkillVisualPreview name={card.name} source={card.source} locale={locale} cover={card.cover} />
      </Link>

      <div className="flex flex-1 flex-col gap-4 p-4 sm:p-5">
        <div className="flex flex-1 flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium text-foreground/80">
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", card.enabled ? "bg-success-dot" : "bg-subtle-foreground")}
              />
              <span className="truncate">{setupText}</span>
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {card.source === "team" ? <Badge variant="secondary">{t("skillsTeamBadge")}</Badge> : null}
              {card.shadowed ? <Badge variant="outline">{t("skillsShadowedBadge")}</Badge> : null}
              {!card.enabled ? <Badge variant="outline">{t("skillsOffBadge")}</Badge> : null}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <h2 className="text-lg leading-snug font-semibold tracking-[-0.015em] text-foreground">
              <Link onNavigate={onOpen} href={detailUrl} className="hover:text-primary">
                {card.title}
              </Link>
            </h2>
            <p className="text-sm leading-[1.55] text-muted-foreground">{card.tagline}</p>
          </div>
        </div>

        <div className="flex flex-col gap-4">
          {primaryPrompt ? (
            <div className="border-l-2 border-primary/35 bg-sidebar/75 px-3 py-2 text-xs leading-[1.5] text-foreground/85">
              <p className="line-clamp-2">“{primaryPrompt}”</p>
            </div>
          ) : null}

          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <FileText className="size-3 shrink-0" aria-hidden />
            <span className="truncate">
              {primaryPrompt
                ? t("skillsDeliversLabel", { deliverable: card.deliverable })
                : `/${card.name} · ${t("skillsPackageFiles", { count: String(card.filesCount) })}`}
            </span>
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              {card.shadowed ? (
                <Link onNavigate={onOpen} href={skillHref(card.name)} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  {t("skillsOpenTeamVersion")}
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </Link>
              ) : card.enabled ? (
                <>
                  <Link onClick={() => trackProductEvent("waka_skill_selected", { origin: "skill_card", source_kind: card.source })} href={skillChatHref(card.name, primaryPrompt)} className={buttonVariants({ size: "sm" })}>
                    {t("skillsTryInChat")}
                    <ArrowUpRight className="size-3.5" aria-hidden />
                  </Link>
                  <SkillChannelLinks channels={connectedChannels} name={card.name} prompt={primaryPrompt} source={card.source} origin="skill_card" />
                </>
              ) : (
                <Button size="sm" disabled>
                  {t("skillsTryInChat")}
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </Button>
              )}
            </div>
            <div className="flex items-center gap-3">
              {card.solutionHref ? (
                <Link
                  href={card.solutionHref}
                  className="text-xs font-medium text-primary underline-offset-4 transition-colors hover:underline"
                >
                  {t("skillsLearnMore")}
                </Link>
              ) : null}
              <Link
                onNavigate={onOpen} href={detailUrl}
                className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {t("skillsDetailsFiles")}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function TeachCard({ title, body, icon, href, onClick }: {
  title: string; body: string; icon: React.ReactNode; href?: string; onClick?: () => void;
}) {
  const className = "flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-4 text-left hover:border-foreground/30 focus-visible:outline-ring";
  const content = (
    <>
      <span className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-5">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-md font-semibold">{title}</span>
        <span className="text-sm leading-relaxed text-muted-foreground">{body}</span>
      </span>
      <ArrowUpRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
    </>
  );
  return href
    ? <Link className={className} href={href} aria-label={title}>{content}</Link>
    : <button type="button" className={className} onClick={onClick} aria-label={title}>{content}</button>;
}
