"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { PageLoadError } from "@/components/page-header";
import { SettingRow, settingsPanel } from "@/components/settings-panel";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { TeamSettings } from "@/lib/api/team-settings";
import { APPROVAL_MODES, isApprovalMode } from "@/lib/approval-mode";
import { APPROVAL_MODE_COPY } from "@/lib/approval-mode-copy";
import { useLocale } from "@/lib/i18n";

/** Settings that apply to every member. Only admins change them; members see the current state. */
export function TeamMemberSettings({ orgId }: { orgId: string }) {
  const { locale, t } = useLocale();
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

  async function save(change: Partial<TeamSettings>) {
    setSaving(true);
    try {
      const response = await fetch(url, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(change),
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
  const { label, kept, modes } = APPROVAL_MODE_COPY[locale];
  return (
    <div className={settingsPanel}>
      <SettingRow label={label} hintId={id + "-mode-hint"} hint={`${modes[settings.approvalMode].note} ${kept}`}>
        <Select value={settings.approvalMode} disabled={!settings.canManage || saving}
          onValueChange={value => { if (isApprovalMode(value) && value !== settings.approvalMode) void save({ approvalMode: value }); }}>
          <SelectTrigger className="w-full" aria-label={label} aria-describedby={id + "-mode-hint"}>
            <SelectValue>{modes[settings.approvalMode].name}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {APPROVAL_MODES.map(mode => <SelectItem key={mode} value={mode}>{modes[mode].name}</SelectItem>)}
          </SelectContent>
        </Select>
      </SettingRow>
      <div className="flex items-center gap-6 px-5 py-4">
        <div className="min-w-0 flex-1 space-y-[3px]">
          <span id={id} className="block text-sm font-medium text-foreground">{t("coverOutOfOffice")}</span>
          <p id={id + "-hint"} className="text-[13px] text-muted-foreground">{t(settings.canManage ? "coverOutOfOfficeHint" : "coverOutOfOfficeMember")}</p>
        </div>
        <Switch aria-labelledby={id} aria-describedby={id + "-hint"} checked={settings.coverOutOfOffice}
          disabled={!settings.canManage || saving} onCheckedChange={checked => void save({ coverOutOfOffice: checked })} />
      </div>
    </div>
  );
}
