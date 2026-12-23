"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { PageLoadError } from "@/components/page-header";
import { settingsPanel } from "@/components/settings-panel";
import { Switch } from "@/components/ui/switch";
import type { TeamSettings } from "@/lib/api/team-settings";
import { useLocale } from "@/lib/i18n";

/** Settings that apply to every member. Only admins change them; members see the current state. */
export function TeamMemberSettings({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const id = useId();
  const [settings, setSettings] = useState<TeamSettings | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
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

  async function save(coverOutOfOffice: boolean) {
    setSaving(true);
    try {
      const response = await fetch(url, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ coverOutOfOffice }),
      });
      if (!response.ok) throw new Error();
      setSettings(await response.json() as TeamSettings);
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setSaving(false);
    }
  }

  if (settings === "error") return <PageLoadError message={t("errorGeneric")} onRetry={() => setAttempt(attempt + 1)} />;
  if (!settings) return <p role="status">{t("liveDataLoading")}</p>;
  return (
    <div className={settingsPanel}>
      <div className="flex items-center gap-6 px-5 py-4">
        <div className="min-w-0 flex-1 space-y-[3px]">
          <span id={id} className="block text-sm font-medium text-foreground">{t("coverOutOfOffice")}</span>
          <p id={id + "-hint"} className="text-[13px] text-muted-foreground">{t(settings.canManage ? "coverOutOfOfficeHint" : "coverOutOfOfficeMember")}</p>
        </div>
        <Switch aria-labelledby={id} aria-describedby={id + "-hint"} checked={settings.coverOutOfOffice}
          disabled={!settings.canManage || saving} onCheckedChange={checked => void save(checked)} />
      </div>
    </div>
  );
}
