"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Copy, FileText } from "lucide-react";

import { ChannelLogo } from "@/components/brand-icons";
import { SkillVisualPreview } from "@/components/skill-visual-preview";
import { Button, buttonVariants } from "@/components/ui/button";
import { useLocale } from "@/lib/i18n";
import {
  showcaseForSkill,
  skillChannelHref,
  skillChatHref,
  skillCommandText,
  type ConnectedSkillChannel,
} from "@/lib/skill-showcase";
import { useConnectedSkillChannels } from "@/lib/use-connected-channels";
import { useCopy } from "@/lib/use-copy";
import { skillHref } from "@/lib/use-skills";

const CHANNEL_USE_KEY: Record<ConnectedSkillChannel["id"], "skillsUseInWhatsapp" | "skillsUseInTelegram" | "skillsUseInSlack"> = {
  whatsapp: "skillsUseInWhatsapp",
  telegram: "skillsUseInTelegram",
  slack: "skillsUseInSlack",
};

type SkillPlaybookBannerProps = {
  name: string;
  description: string;
  source: "managed" | "team";
  enabled: boolean;
  shadowed?: boolean;
  files: readonly string[];
};

/**
 * Editorial quick-launch header placed above SKILL.md on detail pages: shows plain-language purpose,
 * readiness badge, deliverable, clickable starter prompts into /chat, and compact file links.
 */
export function SkillPlaybookBanner({ name, description, source, enabled, shadowed = false, files }: SkillPlaybookBannerProps) {
  const { t, locale } = useLocale();
  const { copied, copy } = useCopy();
  const connectedChannels = useConnectedSkillChannels();
  const card = showcaseForSkill({ name, description, source, enabled, shadowed, filesCount: files.length }, locale);
  const canLaunch = enabled && !shadowed;
  const primaryPrompt = card.prompts[0];
  const setupLabel = card.setup === "aisa"
    ? t("skillsSetupAisa")
    : card.setup === "ready"
      ? t("skillsSetupReady")
      : t("skillsSetupTeam");

  function launchChat() {
    trackProductEvent("waka_skill_selected", { origin: "skill_detail", source_kind: source });
    trackProductEvent("waka_playbook_started", { category: card.category, signed_in: true, destination: "chat" });
  }

  return (
    <section aria-label={card.title} className="border-b border-border bg-sidebar/60 px-4 py-6 md:px-8">
      <div className="mx-auto flex max-w-[780px] flex-col gap-5">
        <div className="grid grid-cols-1 items-start gap-5 md:grid-cols-[1fr_320px] md:items-center">
          <div className="flex min-w-0 flex-col gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground/80">
              <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${enabled ? "bg-success-dot" : "bg-subtle-foreground"}`} />
              {setupLabel}
            </span>
            <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] text-foreground">{card.title}</h2>
            <p className="max-w-[56ch] text-sm leading-[1.6] text-muted-foreground">{card.tagline}</p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <FileText className="size-3.5 shrink-0" aria-hidden />
              <span>{t("skillsDeliversLabel", { deliverable: card.deliverable })}</span>
            </p>
          </div>
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <SkillVisualPreview name={name} source={source} locale={locale} cover={card.cover} compact className="border-b-0" />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {shadowed ? (
            <Link href={skillHref(name)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {t("skillsOpenTeamVersion")}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          ) : canLaunch ? (
            <Link onClick={launchChat} href={skillChatHref(name, primaryPrompt)} className={buttonVariants({ size: "sm" })}>
              {t("skillsTryInChat")}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          ) : (
            <Button size="sm" disabled>
              {t("skillsTryInChat")}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Button>
          )}
          {canLaunch
            ? connectedChannels.map((channel) => (
                <a
                  key={channel.id}
                  onClick={() => trackProductEvent("waka_skill_selected", { origin: "skill_detail", source_kind: source })} href={skillChannelHref(channel, name, primaryPrompt)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <ChannelLogo id={channel.id} className="size-3.5 shrink-0" />
                  {t(CHANNEL_USE_KEY[channel.id])}
                  <ArrowUpRight className="size-3.5 shrink-0 opacity-70" aria-hidden />
                </a>
              ))
            : null}
          {card.solutionHref ? (
            <Link href={card.solutionHref} className={buttonVariants({ variant: "ghost", size: "sm" })}>
              {t("skillsLearnMore")}
              <ArrowUpRight className="size-3.5 shrink-0 opacity-70" aria-hidden />
            </Link>
          ) : null}
        </div>

        {card.prompts.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-muted-foreground">{t("skillsExamplePrompts")}</p>
            <div className="grid grid-cols-1 gap-2">
              {card.prompts.map((prompt, index) => (
                <div
                  key={index}
                  className="group flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm transition-colors hover:border-foreground/30"
                >
                  {canLaunch ? (
                    <Link
                      onClick={launchChat} href={skillChatHref(name, prompt)}
                      className="flex min-w-0 flex-1 items-center justify-between gap-4 text-left text-foreground/90 hover:text-foreground"
                    >
                      <span className="min-w-0 flex-1 leading-[1.55]">“{prompt}”</span>
                      <span className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-primary opacity-80 transition-opacity group-hover:opacity-100">
                        {t("skillsRunPrompt")}
                        <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
                      </span>
                    </Link>
                  ) : (
                    <span className="min-w-0 flex-1 leading-[1.55] text-muted-foreground">“{prompt}”</span>
                  )}
                  <button
                    type="button"
                    aria-label={t("skillsCopy")}
                    onClick={() => void copy(skillCommandText(name, prompt), `prompt-${index}`)}
                    className="inline-flex size-7 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {copied === `prompt-${index}` ? <Check className="size-3.5 text-success" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {files.length > 1 ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-border/80 pt-3 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-medium text-foreground/75">
              <FileText className="size-3.5" aria-hidden />
              {t("skillsPackageFiles", { count: String(files.length) })}
            </span>
            {files.slice(0, 6).map((filePath) => (
              <Link
                key={filePath}
                href={skillHref(name, filePath, source === "managed")}
                className="rounded-sm border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground/80 transition-colors hover:border-foreground/30 hover:text-foreground"
              >
                {filePath}
              </Link>
            ))}
            {files.length > 6 ? <span className="text-[11px]">+{files.length - 6}</span> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
