"use client";

import { useEffect, useState } from "react";

import { PageLoadError } from "@/components/page-header";
import { settingsPanel, SwitchRow } from "@/components/settings-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { useSettingSaves } from "@/hooks/use-setting-saves";
import type { TeamSettings } from "@/lib/api/team-settings";
import { useLocale } from "@/lib/i18n";

type Setting = "coverOutOfOffice" | "allowMemberCustomTools" | "nextStepSuggestions" | "cloudBrowserEnabled";

/** Settings that apply to every member. Only admins change them; members see the current state. */
export function TeamMemberSettings({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const [settings, setSettings] = useState<TeamSettings | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { saves, save } = useSettingSaves();
  const url = `/api/orgs/${encodeURIComponent(orgId)}/team`;

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error();
      const next = await response.json() as TeamSettings;
      if (!controller.signal.aborted) setSettings(next);
    }).catch(() => { if (!controller.signal.aborted) setSettings("error"); });
    return () => controller.abort();
  }, [url, attempt]);

  if (settings === "error") return <PageLoadError message={t("errorGeneric")} onRetry={() => setAttempt(attempt + 1)} />;
  if (!settings) return (
    <div role="status" aria-busy="true" className={settingsPanel}>
      <span className="sr-only">{t("liveDataLoading")}</span>
      {[0, 1, 2].map((row) => (
        <div key={row} aria-hidden className="flex min-h-[68px] items-center gap-6 px-5">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-48 max-w-full" />
            <Skeleton className="h-3 w-96 max-w-full" />
          </div>
          <Skeleton className="h-5 w-9 rounded-full" />
        </div>
      ))}
    </div>
  );
  const { canManage } = settings;
  const row = (name: Setting, label: string, hint: string) => {
    const checked = settings[name];
    // Missing where the installation does not offer it to this team, or a custom model endpoint has no suggestions.
    return checked === undefined ? null : (
      <SwitchRow label={label} hint={hint} checked={checked} save={saves[name]} disabled={!canManage || saves[name]?.status === "saving"}
        onChange={(value) => void save(name, async () => {
          const response = await fetch(url, {
            method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ [name]: value }),
          });
          const body = await response.json().catch(() => null);
          if (!response.ok) return { error: { code: body?.error, status: response.status } };
          setSettings(body as TeamSettings);
          return {};
        })} />
    );
  };
  return (
    <div className={settingsPanel}>
      {row("coverOutOfOffice", t("coverOutOfOffice"), t(canManage ? "coverOutOfOfficeHint" : "coverOutOfOfficeMember"))}
      {row("allowMemberCustomTools", t("allowMemberCustomTools"),
        t(canManage || settings.allowMemberCustomTools ? "allowMemberCustomToolsHint" : "allowMemberCustomToolsMember"))}
      {row("nextStepSuggestions", t("nextStepSuggestions"), t("nextStepSuggestionsHint"))}
      {row("cloudBrowserEnabled", t("cloudBrowser"), t(canManage || settings.cloudBrowserEnabled ? "cloudBrowserHint" : "cloudBrowserMember"))}
    </div>
  );
}
