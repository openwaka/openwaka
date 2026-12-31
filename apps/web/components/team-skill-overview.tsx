"use client";

import Link from "next/link";
import { ArrowLeft, Copy, Download, FileText, GraduationCap, Lock, MessageCircle, MoreHorizontal, Pencil, Power, PowerOff, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Markdown } from "@/components/markdown";
import { SkillAccounts } from "@/components/skill-accounts";
import { SkillChannelLinks } from "@/components/skill-channel-links";
import { useSkillsWorkspace } from "@/components/skills-workspace";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { SkillDetail } from "@/lib/api/skill-types";
import { useLocale } from "@/lib/i18n";
import { skillChatHref, skillCommandText, skillTitle } from "@/lib/skill-showcase";
import { readsLabel, SKILL_FILE, skillFolderPath } from "@/lib/skills-model";
import { useConnectedSkillChannels } from "@/lib/use-connected-channels";
import { useCopy } from "@/lib/use-copy";
import { teamSkillFileHref } from "@/lib/use-skills";

type Props = {
  skill: SkillDetail;
  shadowing?: boolean;
  exportHref?: string;
  busy: boolean;
  edit?: () => void;
  toggle: () => void;
  confirmDelete: () => void;
};

/** The published copy only. Direct file links and edits still use the file workspace. */
export function TeamSkillOverview({ skill, shadowing, exportHref, busy, edit, toggle, confirmDelete }: Props) {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const { isAdmin } = useSkillsWorkspace();
  const { copy } = useCopy();
  const channels = useConnectedSkillChannels();
  const { name, enabled } = skill;
  const path = skillFolderPath(name);
  const chat = orgId ? skillChatHref(name) + "&org=" + encodeURIComponent(orgId) : null;

  function trySkill() {
    trackProductEvent("waka_skill_selected", { origin: "skill_detail", source_kind: "team" });
    trackProductEvent("waka_playbook_started", { category: "team", signed_in: true, destination: "chat" });
  }

  return (
    <div className="mx-auto w-full max-w-[1104px] px-4 py-5 text-sm md:px-8 md:py-12">
      <Link prefetch={false} href="/skills" aria-label={t("skillsDetailBack")} className="inline-flex items-center gap-1.5 text-2sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />{t("skillsTitle")}
      </Link>
      <header className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-4 border-b pb-6">
        <div className="flex min-w-0 flex-1 items-center gap-3 md:gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-lg border bg-card text-muted-foreground md:size-12"><GraduationCap className="size-6" aria-hidden /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="min-w-0 text-lg font-semibold tracking-tight wrap-anywhere md:text-2.5xl">{skillTitle(name, "team", locale)}</h1>
              <Badge variant={enabled ? "success" : "secondary"}>{t(enabled ? "skillsAvailable" : "skillsOffBadge")}</Badge>
            </div>
            <p className="mt-1 text-2sm text-muted-foreground">{t("skillsSetupTeam")}</p>
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label={t("skillsMoreActions")} />}>
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            {isAdmin && <DropdownMenuItem disabled={busy || !edit} onClick={edit}><Pencil />{t("skillsEdit")}</DropdownMenuItem>}
            <DropdownMenuItem render={<Link prefetch={false} href={teamSkillFileHref(name, SKILL_FILE)} />}>
              <FileText />{t("skillsViewSource")}
            </DropdownMenuItem>
            {exportHref && <DropdownMenuItem render={<a href={exportHref} download={name + ".zip"} />}>
              <Download />{t("skillsDownloadZip")}
            </DropdownMenuItem>}
            <DropdownMenuItem onClick={async () => { if (await copy(path, "path")) toast.success(t("skillsCopied")); }}>
              <Copy />{t("skillsCopyPath")}
            </DropdownMenuItem>
            {isAdmin && <>
              <DropdownMenuItem disabled={busy} onClick={toggle}>
                {enabled ? <PowerOff /> : <Power />}{t(enabled ? "skillsTurnOff" : "skillsTurnOn")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={busy} onClick={confirmDelete}><Trash2 />{t("skillsDelete")}</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
        {enabled && chat && <a href={chat} target="_blank" rel="noopener noreferrer" onClick={trySkill}
          className={buttonVariants({ className: "max-md:w-full max-md:min-h-11" })}>
          <MessageCircle aria-hidden />{t("skillsTryInChat")}
        </a>}
      </header>
      {!enabled && <p className="mt-4 rounded-lg bg-muted px-4 py-3">{t("skillsOffNotice")}</p>}
      {shadowing && <p className="mt-4 rounded-lg bg-muted px-4 py-3">{t("skillsShadowed")}</p>}
      {!isAdmin && <p className="mt-4 flex items-center gap-2 text-2sm text-muted-foreground">
        <Lock className="size-3.5 shrink-0" aria-hidden />{t("skillsAdminEdits")}
      </p>}
      <div className="mt-6 grid gap-8 md:grid-cols-[minmax(0,1fr)_minmax(12rem,25%)] lg:gap-12">
        <div className="min-w-0 space-y-8 wrap-anywhere">
          {skill.description && <p className="leading-relaxed">{skill.description}</p>}
          {!!skill.connectors?.length && <SkillAccounts providers={skill.connectors} inset />}
          {skill.instructions && <section>
            <h2 className="mb-3 text-md font-semibold">{t("skillsHowItWorks")}</h2>
            <article className="rounded-xl border bg-card p-4 md:p-5">
              <Markdown source={skill.instructions} variant="document" className="[&>:first-child]:mt-0 [&>:last-child]:mb-0" />
            </article>
          </section>}
          {!!skill.ignoredFields?.length && <p className="text-muted-foreground">{t("skillsIgnoredFields", { fields: skill.ignoredFields.join(", ") })}</p>}
          <section>
            <h2 className="mb-3 text-md font-semibold">{t("skillsPackageFiles", { count: skill.files.length })}</h2>
            <ul className="flex flex-wrap gap-2">
              {skill.files.map(file => <li className="min-w-0" key={file.path}>
                <Link href={teamSkillFileHref(name, file.path)} prefetch={false} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-2sm hover:bg-muted">
                  <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 break-all">{file.path}</span>
                </Link>
              </li>)}
            </ul>
          </section>
        </div>
        <aside aria-label={t("skillsInfoBtn")} className="min-w-0 space-y-5 wrap-anywhere max-md:border-t max-md:pt-5">
          <dl className="space-y-5 [&_dd]:mt-1 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
            <div><dt>{t("skillsCommandLabel")}</dt><dd><code>{skillCommandText(name)}</code></dd></div>
            <div><dt>{t("skillsInfoScope")}</dt><dd>{t("skillsInfoScopeAll")}</dd></div>
            <div><dt>{t("skillsInfoPath")}</dt><dd className="font-mono text-2sm">{path}</dd></div>
            {isAdmin && skill.reads && <div><dt>{t("skillsInfoReads")}</dt><dd>{readsLabel(skill.reads, locale)}</dd></div>}
          </dl>
          {enabled && channels.length > 0 && <div className="flex flex-wrap gap-2">
            <SkillChannelLinks channels={channels} name={name} source="team" origin="skill_detail" />
          </div>}
        </aside>
      </div>
    </div>
  );
}
