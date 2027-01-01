"use client";

import Link from "next/link";
import { ArrowLeft, Check, Copy, Download, FileText, GraduationCap, MessageCircle, MoreHorizontal, Power, PowerOff } from "lucide-react";
import { toast } from "sonner";

import { Markdown } from "@/components/markdown";
import { SkillAccounts } from "@/components/skill-accounts";
import { SkillChannelLinks } from "@/components/skill-channel-links";
import { SkillCover } from "@/components/skill-cover";
import { useSkillsWorkspace } from "@/components/skills-workspace";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { managedSkillUrl } from "@/lib/api/real-client";
import { useLocale } from "@/lib/i18n";
import { withOrg } from "@/lib/org-link";
import { PLAYBOOK_CATEGORY_COPY } from "@/lib/skill-categories";
import { showcaseForSkill, skillChatHref, skillCommandText } from "@/lib/skill-showcase";
import playbookSteps from "@/lib/generated/skill-steps.json";
import { SKILL_FILE } from "@/lib/skills-model";
import { useConnectedSkillChannels } from "@/lib/use-connected-channels";
import { useCopy } from "@/lib/use-copy";
import { skillFileHref, skillHref, type ManagedEntry } from "@/lib/use-skills";

type Props = {
  skill: ManagedEntry;
  detail: { instructions: string; ignoredFields: string[]; connectors: string[] };
  orgId: string;
  busy: boolean;
  onCopy: () => void;
  onToggle: () => void;
};

export function ManagedSkillOverview({ skill, detail, orgId, busy, onCopy, onToggle }: Props) {
  const { t, locale } = useLocale();
  const { isAdmin } = useSkillsWorkspace();
  const { billingEnabled } = useWorkbenchOrg();
  const { copied, copy } = useCopy();
  const channels = useConnectedSkillChannels();
  const { name, enabled, shadowed, files } = skill;
  const card = showcaseForSkill({ ...skill, source: "managed", filesCount: files.length }, locale);
  const steps = Object.hasOwn(playbookSteps, name) ? playbookSteps[name as keyof typeof playbookSteps][locale] : undefined;
  const canTry = enabled && !shadowed;
  const setup = card.setup === "aisa" ? t("skillsSetupAisa") : card.setup === "ready" ? t("skillsSetupReady") : null;
  const chat = (prompt?: string) => withOrg(skillChatHref(name, prompt), orgId);

  function trySkill() {
    trackProductEvent("waka_skill_selected", { origin: "skill_detail", source_kind: "managed" });
    trackProductEvent("waka_playbook_started", { category: card.category, signed_in: true, destination: "chat" });
  }

  return (
    <div className="mx-auto w-full max-w-[1104px] px-4 py-5 text-sm md:px-8 md:py-12">
      <Link prefetch={false} href="/skills" aria-label={t("skillsDetailBack")} className="inline-flex items-center gap-1.5 text-2sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />{t("skillsTitle")}
      </Link>
      <header className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-4">
        <div className="flex min-w-0 flex-1 items-center gap-3 md:gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-lg border bg-card text-muted-foreground md:size-12"><GraduationCap className="size-6" aria-hidden /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="min-w-0 text-lg font-semibold tracking-tight wrap-anywhere md:text-2.5xl">{card.title}</h1>
              <Badge variant={canTry ? "success" : "secondary"}>{t(!enabled ? "skillsOffBadge" : shadowed ? "skillsShadowedBadge" : "skillsAvailable")}</Badge>
            </div>
            <p className="mt-1 text-2sm text-muted-foreground">
              {t("skillsManagedRoot")}{card.category !== "team" && " · " + PLAYBOOK_CATEGORY_COPY[card.category][locale].label}
            </p>
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label={t("skillsMoreActions")} />}>
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            {isAdmin && <DropdownMenuItem disabled={busy} onClick={onCopy}><Copy />{t("skillsManagedCopy")}</DropdownMenuItem>}
            <DropdownMenuItem render={<Link prefetch={false} href={skillFileHref(name, SKILL_FILE, true)} />}>
              <FileText />{t("skillsViewSource")}
            </DropdownMenuItem>
            <DropdownMenuItem render={<a href={managedSkillUrl(orgId, name) + "?download=1"} download={name + ".zip"} />}>
              <Download />{t("skillsDownloadZip")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={async () => {
              if (await copy(skillHref(name, undefined, true), "path")) toast.success(t("skillsCopied"));
              else toast.error(t("chatCopyFailed"));
            }}><Copy />{t("skillsCopyPagePath")}</DropdownMenuItem>
            {isAdmin && <>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={busy} onClick={onToggle}>
                {enabled ? <PowerOff /> : <Power />}{t(enabled ? "skillsTurnOff" : "skillsTurnOn")}
              </DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
        {shadowed ? <Link href={skillHref(name)} className={buttonVariants({ variant: "outline", className: "max-md:w-full max-md:min-h-11" })}>
          {t("skillsOpenTeamVersion")}
        </Link> : canTry && <a href={chat(card.prompts[0])} target="_blank" rel="noopener noreferrer" onClick={trySkill}
          className={buttonVariants({ className: "max-md:w-full max-md:min-h-11" })}>
          <MessageCircle aria-hidden />{t("skillsTryInChat")}
        </a>}
      </header>
      {!enabled && <p className="mt-4 rounded-lg bg-muted px-4 py-3">{t("skillsOffNotice")}</p>}
      {shadowed && <p className="mt-4 rounded-lg bg-muted px-4 py-3">{t("skillsShadowed")}</p>}
      {card.cover && <div className="mt-6 overflow-hidden rounded-xl border bg-card">
        <SkillCover cover={card.cover} className="mx-auto max-w-[352px]" />
      </div>}
      <div className="mt-6 grid gap-8 border-t pt-6 md:grid-cols-[minmax(0,1fr)_minmax(12rem,25%)] lg:gap-12">
        <div className="min-w-0 space-y-8 wrap-anywhere">
          <div className="space-y-3">
            <p className="leading-relaxed">{card.tagline}</p>
            {detail.connectors.length ? <SkillAccounts providers={detail.connectors} inset /> : canTry && setup && (
              <p className="flex items-center gap-2 text-2sm text-muted-foreground"><span aria-hidden className="size-2 shrink-0 rounded-full bg-success-dot" />{setup}</p>
            )}
            {card.deliverable && <p className="flex items-start gap-1.5 text-2sm text-muted-foreground">
              <FileText className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("skillsDeliversLabel", { deliverable: card.deliverable })}
            </p>}
          </div>
          {card.prompts.length > 0 && <section>
            <h2 className="mb-3 text-md font-semibold">{t("skillsPromptExamples")}</h2>
            <ul className="divide-y rounded-xl border bg-card">
              {card.prompts.map((prompt, index) => <li key={prompt} className="flex flex-wrap items-center justify-end gap-2 px-3 py-3 md:px-4">
                <span className="min-w-0 flex-1 leading-relaxed max-sm:basis-full">{prompt}</span>
                {canTry && <a href={chat(prompt)} target="_blank" rel="noopener noreferrer" onClick={trySkill}
                  className={buttonVariants({ variant: "outline", size: "sm", className: "max-sm:flex-1 max-md:min-h-11" })}>{t("skillsRunPrompt")}</a>}
                <Button variant="ghost" size="icon-sm" aria-label={t("skillsCopy")} className="text-muted-foreground max-md:size-11"
                  onClick={async () => {
                    if (!await copy(canTry ? skillCommandText(name, prompt) : prompt, String(index))) toast.error(t("chatCopyFailed"));
                  }}>
                  {copied === String(index) ? <Check className="text-success" /> : <Copy />}
                </Button>
              </li>)}
            </ul>
          </section>}
          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-md font-semibold">{t("skillsHowItWorks")}</h2>
              {card.solutionHref && <Link href={card.solutionHref} className="text-2sm font-medium text-primary hover:underline">{t("skillsLearnMore")}</Link>}
            </div>
            <article className="rounded-xl border bg-card p-4 md:p-5">
              {steps?.length ? <ol className="list-decimal space-y-2 pl-5 leading-relaxed">
                {steps.map(step => <li key={step.title}><strong className="block">{step.title}</strong>{step.body}</li>)}
              </ol> : <Markdown source={detail.instructions} variant="document" className="[&>:first-child]:mt-0 [&>:last-child]:mb-0" />}
            </article>
          </section>
          {!!detail.ignoredFields.length && <p className="text-muted-foreground">{t("skillsIgnoredFields", { fields: detail.ignoredFields.join(", ") })}</p>}
          <section>
            <h2 className="mb-3 text-md font-semibold">{t("skillsPackageFiles", { count: files.length })}</h2>
            <ul className="flex flex-wrap gap-2">
              {files.map(path => <li className="min-w-0" key={path}>
                <Link href={skillFileHref(name, path, true)} prefetch={false} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-2sm hover:bg-muted">
                  <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 break-all">{path}</span>
                </Link>
              </li>)}
            </ul>
          </section>
        </div>
        <aside aria-label={t("skillsInfoBtn")} className="min-w-0 space-y-5 wrap-anywhere max-md:border-t max-md:pt-5">
          <dl className="space-y-5 [&_dd]:mt-1 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
            {canTry && <div><dt>{t("skillsCommandLabel")}</dt><dd><code>{skillCommandText(name)}</code></dd></div>}
            {billingEnabled && card.setup === "aisa" && <div><dt>{t("skillsDataCost")}</dt><dd>{t("skillsDataCostHelp")}</dd></div>}
            <div><dt>{t("skillsInfoScope")}</dt><dd>{t("skillsInfoScopeAll")}</dd></div>
            <div><dt>{t("skillsManagedRoot")}</dt><dd>{t("skillsManagedUpdates")}</dd></div>
          </dl>
          {canTry && channels.length > 0 && <div className="flex flex-wrap gap-2">
            <SkillChannelLinks channels={channels} name={name} prompt={card.prompts[0]} source="managed" origin="skill_detail" />
          </div>}
        </aside>
      </div>
    </div>
  );
}
