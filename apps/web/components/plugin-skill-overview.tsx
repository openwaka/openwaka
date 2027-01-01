"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronRight, GraduationCap, Lock, MessageCircle } from "lucide-react";

import { PageLoadError } from "@/components/page-header";
import { packageTitle, PluginConnections, usePluginCatalog } from "@/components/plugin-catalog";
import { SkillAccounts } from "@/components/skill-accounts";
import { SkillChannelLinks } from "@/components/skill-channel-links";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { useLocale } from "@/lib/i18n";
import { withOrg } from "@/lib/org-link";
import { pluginProviders } from "@/lib/skill-accounts";
import { skillChatHref, skillCommandText } from "@/lib/skill-showcase";
import { useConnectedSkillChannels } from "@/lib/use-connected-channels";

/** Read only the installed catalog. A missing installation must never open a same-name team skill. */
export function PluginSkillOverview({ installation, name }: { installation: string | null; name: string }) {
  const { orgId, pluginPreview } = useWorkbenchOrg();
  const { t } = useLocale();
  const { items, reload } = usePluginCatalog(pluginPreview && installation ? orgId : null, "");
  const channels = useConnectedSkillChannels();
  useEffect(() => {
    // An admin may have changed the installation in another tab.
    function refresh() { reload(); }
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [reload]);
  const back = <Link prefetch={false} href="/skills" aria-label={t("skillsDetailBack")} className="inline-flex items-center gap-1.5 text-2sm text-muted-foreground hover:text-foreground">
    <ArrowLeft aria-hidden className="size-3.5" />{t("skillsTitle")}
  </Link>;
  if (!orgId || (pluginPreview && installation && items === undefined)) return <Skeleton className="m-6 h-24" />;
  if (items === null) return <PageLoadError error="NETWORK_ERROR" onRetry={reload} />;
  const plugin = items?.find(item => item.id === installation);
  const skill = plugin?.skills.find(item => item.name === name);
  if (!plugin || !skill) return <div className="space-y-4 p-6">{back}<p>{t("skillsDetailNotFound")}</p></div>;

  const command = skill.command;
  const providers = pluginProviders(skill.connectors ?? []);
  const parent = "/connector?plugin=" + encodeURIComponent(plugin.id);
  return (
    <div className="mx-auto w-full max-w-[1104px] px-4 py-5 text-sm md:px-8 md:py-12">
      {back}
      <header className="mt-4 flex flex-wrap items-center gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-3 md:gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-lg border bg-card text-muted-foreground md:size-12"><GraduationCap aria-hidden className="size-6" /></span>
          <div className="min-w-0 wrap-anywhere">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="min-w-0 text-lg font-semibold tracking-tight md:text-2.5xl">{name}</h1>
              <Badge variant={command ? "success" : "secondary"}>{t(command ? "skillsAvailable" : !plugin.enabled ? "skillsOffBadge" : "pluginServiceMissing")}</Badge>
              <Link className="inline-flex min-w-0 items-center gap-1 text-2sm font-medium text-primary hover:underline" prefetch={false} href={parent}>
                <span className="min-w-0">{packageTitle(plugin)}</span><ChevronRight className="size-3.5 shrink-0" aria-hidden />
              </Link>
            </div>
            <p className="mt-1 text-2sm text-muted-foreground">{t("skillsListPlugins")}</p>
          </div>
        </div>
        {command && <a href={withOrg(skillChatHref(command), orgId)} target="_blank" rel="noopener noreferrer"
          onClick={() => trackProductEvent("waka_plugin_link_clicked", { org_id: orgId, destination: "chat" })}
          className={buttonVariants({ className: "max-md:w-full max-md:min-h-11" })}>
          <MessageCircle aria-hidden />{t("skillsTryInChat")}
        </a>}
      </header>
      <div className="mt-6 flex items-start gap-2 rounded-lg bg-muted px-4 py-3">
        <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="space-y-1">
          <p>{t("skillsPluginReadOnly")}</p>
          {!command && <p className="font-medium">{t(!plugin.enabled ? "skillsPluginPaused" : "skillsPluginNotReady")}</p>}
        </div>
      </div>
      <div className="mt-6 grid gap-8 border-t pt-6 md:grid-cols-[minmax(0,1fr)_minmax(12rem,25%)] lg:gap-12">
        <div className="min-w-0 space-y-6 wrap-anywhere">
          <p className="leading-relaxed">{skill.description}</p>
          {providers.length > 0 && <SkillAccounts providers={providers} inset />}
          {plugin.connections.length > 0 && <section aria-label={t("skillsPluginServices")}>
            <PluginConnections item={plugin} />
          </section>}
        </div>
        <aside aria-label={t("skillsInfoBtn")} className="min-w-0 space-y-5 wrap-anywhere max-md:border-t max-md:pt-5">
          <dl className="space-y-5 [&_dd]:mt-1 [&_dt]:text-xs [&_dt]:font-medium [&_dt]:text-muted-foreground">
            {command && <div><dt>{t("skillsCommandLabel")}</dt><dd><code>{skillCommandText(command)}</code></dd></div>}
            {plugin.version && <div><dt>{t("skillsPluginVersion")}</dt><dd>{plugin.version}</dd></div>}
            <div><dt>{t("skillsInfoScope")}</dt><dd>{t("skillsInfoScopeAll")}</dd></div>
            <div><dt>{t("pluginSource")}</dt><dd>{[plugin.author, plugin.source === "github" ? "GitHub" : "ZIP"].filter(Boolean).join(" · ")}</dd></div>
          </dl>
          {command && <p className="text-2sm text-muted-foreground">{t("pluginDraftTab")}</p>}
          {command && channels.length > 0 && <div className="flex flex-wrap gap-2">
            <SkillChannelLinks channels={channels} name={command} source="plugin" origin="skill_detail" orgId={orgId} />
          </div>}
        </aside>
      </div>
    </div>
  );
}
