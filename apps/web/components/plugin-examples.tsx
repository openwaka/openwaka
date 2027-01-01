"use client";

import { ArrowUpRight, GraduationCap } from "lucide-react";
import Link from "next/link";
import useSWR from "swr";

import { openCatalogItem } from "@/lib/analytics/catalog-interactions";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { sendJson } from "@/lib/api/real-client";
import { appEventExamples } from "@/lib/app-event-examples";
import { useLocale } from "@/lib/i18n";
import type { ServiceSource } from "@/lib/integration-platforms";
import { withOrg } from "@/lib/org-link";
import { skillHref } from "@/lib/use-skills";
import { Button } from "./ui/button";

// Use only our localized text. Never interpolate account labels or text from a package into a draft.
export function PluginExamples({ orgId, service, watch }: { orgId: string; service?: string; watch?: boolean }) {
  const { t, locale } = useLocale();
  const examples = service === "mcp.shippo.com"
    ? [t("pluginTryRates"), t("pluginTryTracking"), t("pluginTryAddress")]
    : service === "gmail" ? [t("pluginGmailReply"), t("pluginGmailDraft")]
    : service ? [] : [t("pluginTrySkills"), t("pluginTryPlan")];
  const events = service && watch ? appEventExamples(service, locale).slice(0, 2) : [];
  if (service !== "gmail") examples.push(...events);
  if (!examples.length) return null;
  return <>
    {service === "gmail" && watch && <ExampleList orgId={orgId} title={t("connectorWatchTitle", { name: "Gmail" })}
      note={t("pluginWatchDraft")} examples={[t("pluginGmailComplaint"), ...events]} />}
    <ExampleList orgId={orgId} title={t("pluginTryChat")} note={t("pluginDraftTab")} examples={examples} />
  </>;
}

function ExampleList({ orgId, title, note, examples }: {
  orgId: string; title: string; note: string; examples: string[];
}) {
  return <section className="space-y-2 text-sm" aria-label={title}>
    <h2 className="font-semibold">{title}</h2>
    <p className="text-2sm text-muted-foreground">{note}</p>
    <div className="divide-y overflow-hidden rounded-xl border bg-card">
      {examples.map(example => <a key={example} href={withOrg("/chat?prompt=" + encodeURIComponent(example), orgId)}
        target="_blank" rel="noopener noreferrer"
        onClick={() => trackProductEvent("waka_plugin_link_clicked", { org_id: orgId, destination: "chat_example" })}
        className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-accent focus-visible:underline">
        <span>{example}</span><ArrowUpRight className="size-4 shrink-0" aria-hidden />
      </a>)}
    </div>
  </section>;
}

type Match = { name: string; plugin?: string; managed?: boolean; sources?: ServiceSource[] };

export function AppSkills({ orgId, service, unified = false }: { orgId: string; service: string; unified?: boolean }) {
  const { t } = useLocale();
  const query = new URLSearchParams({ skillsFor: service });
  if (unified) query.set("unified", "1");
  const { data, error, mutate } = useSWR("/api/orgs/" + orgId + "/plugins/catalog?" + query, async url => {
    const { status, body } = await sendJson(url, "GET");
    return status === 200 && Array.isArray(body.skills) ? body.skills as Match[] : null;
  });
  if (error || data === null) return <p className="text-sm text-muted-foreground">{t("pluginSkillsUnavailable")}{" "}
    <Button size="sm" variant="link" onClick={() => void mutate()}>{t("retry")}</Button></p>;
  if (!data?.length) return null;
  return <section className="space-y-2 text-sm" aria-label={t("pluginLinkedSkills")}>
    <h2 className="font-semibold">{t("pluginLinkedSkills")}</h2>
    <p className="text-2sm text-muted-foreground">{t("pluginLinkedNote")}</p>
    <ul className="divide-y rounded-xl border bg-card">{data.map((skill, index) => (
      <li key={JSON.stringify([skill.plugin, skill.name])}>
        <Link href={skill.plugin ? "/connector?plugin=" + encodeURIComponent(skill.plugin) : skillHref(skill.name, undefined, skill.managed)}
          onNavigate={() => openCatalogItem(skill.plugin ? "plugins" : "skills", index, "browse", orgId)}
          className="flex items-center gap-3 px-4 py-3 hover:bg-accent focus-visible:underline [overflow-wrap:anywhere]">
          <GraduationCap className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">{skill.name}</span>
          {skill.sources && <span className="text-2sm text-muted-foreground">
            {skill.sources.map(source => t(source === "ads" ? "integrationKindAds" : "integrationKindSocial")).join(" · ")}
          </span>}
        </Link>
      </li>
    ))}</ul>
  </section>;
}
