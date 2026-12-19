"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { openCatalogItem, useCatalogSearch } from "@/lib/analytics/catalog-interactions";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Copy, FileText, MessageSquareText, Upload } from "lucide-react";
import { cn } from "cn";

import { ChannelLogo } from "@/components/brand-icons";
import { PageLoadError } from "@/components/page-header";
import { SkillVisualPreview } from "@/components/skill-visual-preview";
import { useSkillsWorkspace } from "@/components/skills-workspace";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { PLAYBOOK_CATEGORIES, PLAYBOOK_CATEGORY_COPY, type PlaybookCategory } from "@/lib/skill-categories";
import {
  isGalleryManagedSkill,
  showcaseForSkill,
  skillChannelHref,
  skillChatHref,
  sortShowcaseCards,
  type ConnectedSkillChannel,
  type SkillShowcaseCard,
} from "@/lib/skill-showcase";
import { useConnectedSkillChannels } from "@/lib/use-connected-channels";
import { useCopy } from "@/lib/use-copy";
import { skillHref, useSkillsList } from "@/lib/use-skills";

const CHANNEL_USE_KEY: Record<ConnectedSkillChannel["id"], "skillsUseInWhatsapp" | "skillsUseInTelegram" | "skillsUseInSlack"> = {
  whatsapp: "skillsUseInWhatsapp",
  telegram: "skillsUseInTelegram",
  slack: "skillsUseInSlack",
};

type CategoryFilter = "all" | PlaybookCategory;

/** The Skills home: an editorial Playbook Gallery with 1-click chat launch and admin creation/import actions. */
export function SkillsView() {
  const { t, locale } = useLocale();
  const { state, reload } = useSkillsList();
  const { isAdmin, openUpload } = useSkillsWorkspace();
  const connectedChannels = useConnectedSkillChannels();
  const { orgId } = useWorkbenchOrg();
  const [category, setCategory] = React.useState<CategoryFilter>("all");
  const [chatOpen, setChatOpen] = React.useState(false);
  const chatTriggerRef = React.useRef<HTMLButtonElement | null>(null);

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
    <div className="mx-auto flex w-full max-w-[980px] flex-col gap-8 px-4 pt-7 pb-16 md:px-10 md:pt-12 md:pb-20">
      <header className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2.5">
          <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em] text-foreground md:text-[30px]">
            {t("skillsHomeTitle")}
          </h1>
          <p className="max-w-[640px] text-[15px] leading-[1.65] text-muted-foreground">{t("skillsHomeLead")}</p>
        </div>
        {isAdmin ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button ref={chatTriggerRef} variant="outline" size="sm" onClick={() => setChatOpen(true)}>
              <MessageSquareText className="size-3.5" aria-hidden />
              {t("skillsTeachChatBtn")}
            </Button>
            <Button variant="outline" size="sm" onClick={openUpload}>
              <Upload className="size-3.5" aria-hidden />
              {t("skillsUpload")}
            </Button>
          </div>
        ) : null}
      </header>

      {state.status === "error" ? (
        <PageLoadError message={t("syncError", { error: t(errorCopyKey(state.error)) })} onRetry={reload} />
      ) : null}

      {state.status === "loading" ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-busy="true">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-5 w-52" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <nav aria-label={t("skillsTitle")} className="-mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border">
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
                    "-mb-px border-b-2 pb-2.5 text-sm transition-colors",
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
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {visibleCards.map((card, index) => (
                <PlaybookCard onOpen={() => openCatalogItem("skills", index, activeCategory === "all" ? "browse" : "search", orgId)} key={`${card.source}:${card.name}`} card={card} connectedChannels={connectedChannels} />
              ))}
            </div>
          )}
        </>
      )}

      {isAdmin ? (
        <section aria-labelledby="skills-teach-title" className="flex flex-col gap-4 border-t border-border pt-8">
          <h2 id="skills-teach-title" className="text-base font-semibold tracking-[-0.01em] text-foreground">
            {t("skillsTeachTitle")}
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <TeachCard title={t("skillsTeachChatTitle")} body={t("skillsTeachChatBody")}>
              <Button variant="outline" size="sm" onClick={() => setChatOpen(true)}>
                <MessageSquareText className="size-3.5" aria-hidden />
                {t("skillsTeachChatBtn")}
              </Button>
            </TeachCard>
            <TeachCard title={t("skillsUpload")} body={t("skillsTeachUploadBody")}>
              <Button variant="outline" size="sm" onClick={openUpload}>
                <Upload className="size-3.5" aria-hidden />
                {t("skillsUpload")}
              </Button>
            </TeachCard>
          </div>
        </section>
      ) : null}

      <ChatDialog open={chatOpen} onOpenChange={setChatOpen} finalFocus={chatTriggerRef} />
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

      <div className="flex flex-1 flex-col gap-4 p-5">
        <div className="flex flex-1 flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium text-foreground/80">
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", card.enabled ? "bg-success-dot" : "bg-subtle-foreground")}
              />
              <span className="truncate">{setupText}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {card.source === "team" ? <Badge variant="secondary">{t("skillsTeamBadge")}</Badge> : null}
              {card.shadowed ? <Badge variant="outline">{t("skillsShadowedBadge")}</Badge> : null}
              {!card.enabled ? <Badge variant="outline">{t("skillsOffBadge")}</Badge> : null}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <h2 className="text-[17px] leading-snug font-semibold tracking-[-0.015em] text-foreground">
              <Link onNavigate={onOpen} href={detailUrl} className="hover:text-primary">
                {card.title}
              </Link>
            </h2>
            <p className="text-sm leading-[1.55] text-muted-foreground">{card.tagline}</p>
          </div>
        </div>

        <div className="flex flex-col gap-3">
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

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-3.5">
            <div className="flex flex-wrap items-center gap-1.5">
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
                  {connectedChannels.map((channel) => {
                    const label = t(CHANNEL_USE_KEY[channel.id]);
                    return (
                      <a
                        key={channel.id}
                        onClick={() => trackProductEvent("waka_skill_selected", { origin: "skill_card", source_kind: card.source })} href={skillChannelHref(channel, card.name, primaryPrompt)}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={label}
                        title={label}
                        className={buttonVariants({ variant: "outline", size: "icon-sm" })}
                      >
                        <ChannelLogo id={channel.id} className="size-3.5" />
                      </a>
                    );
                  })}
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

function TeachCard({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-card p-5">
      <h3 className="text-[15px] font-semibold text-foreground">{title}</h3>
      <p className="flex-1 text-sm leading-[1.6] text-muted-foreground">{body}</p>
      <div className="mt-1.5 self-start">{children}</div>
    </div>
  );
}

/** "Teach in chat": a message to copy into the person's own chat with Waka. Nothing is sent from here. */
function ChatDialog({
  open,
  onOpenChange,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus: React.RefObject<HTMLElement | null>;
}) {
  const { t } = useLocale();
  const { copied, copy } = useCopy();
  const prompt = t("skillsChatPrompt");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} finalFocus={finalFocus} className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{t("skillsTeachChatBtn")}</DialogTitle>
          <DialogDescription>{t("skillsChatDialogBody")}</DialogDescription>
        </DialogHeader>
        <p data-testid="skills-chat-prompt" className="border border-border bg-secondary p-3.5 text-[13px] leading-7 text-foreground">
          {prompt}
        </p>
        <p className="text-xs text-muted-foreground">{t("skillsChatNote")}</p>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{t("close")}</DialogClose>
          <Button onClick={() => void copy(prompt, "prompt")}>
            {copied === "prompt" ? <Check /> : <Copy />}
            {copied === "prompt" ? t("skillsCopied") : t("skillsChatCopy")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
