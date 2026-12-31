"use client";

import * as React from "react";
import { toast } from "sonner";
import { useRouter, useSearchParams } from "next/navigation";
import { X } from "lucide-react";

import { ChannelConnected } from "@/components/channel-card";
import { ChannelSettingsPage, ConnectionSection, type ChannelSettingsProps } from "@/components/channel-settings";
import { ModelPicker } from "@/components/model-picker";
import { PageLoadError, SearchInput } from "@/components/page-header";
import { SaveFailure, SaveStatus, SettingRow, settingsPanel, SettingsSection, SwitchRow } from "@/components/settings-panel";
import { TeamsAppLink, TeamsNotice } from "@/components/teams-card";
import { TeamsInstallForEveryone, TeamsInstallSteps } from "@/components/teams-install-steps";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { SettingSave } from "@/hooks/use-setting-saves";
import {
  disableTeamsFileReading, disconnectTeamsConnection, readTeamsConnection, readTeamsSettings, updateTeamsAccess, updateTeamsSettings,
  type TeamsSettingsChange,
} from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { teamsAiNotice } from "@/lib/teams-ai";
import { parseTeamsConnection, teamsLoginError, type TeamsConnection } from "@/lib/teams-connection-view";
import { parseEmails, parseTeamsSettings, type TeamsSettings } from "@/lib/teams-settings-view";
import { useAutoSave } from "@/lib/use-auto-save";

/** `/channels/teams`: what Manage opens for Microsoft Teams. The file permission review at Microsoft returns here too. */
export function TeamsSettingsView() {
  const router = useRouter();
  const result = useSearchParams().get("teams");
  const [notice, setNotice] = React.useState(() => teamsLoginError(result));
  React.useEffect(() => {
    if (result !== null) router.replace("/channels/teams", { scroll: false });
  }, [result, router]);
  return (
    <ChannelSettingsPage id="teams" read={readTeamsConnection} parse={parseTeamsConnection} Sections={TeamsSections}
      notice={notice ? <TeamsNotice notice={notice} onDismiss={() => setNotice(undefined)} /> : null} />
  );
}

type AccessChange = { emails: string[]; access: "allow" | "block" | null };

function TeamsSections({ orgId, connection, update, retry }: ChannelSettingsProps<TeamsConnection>) {
  const { t, locale } = useLocale();
  const { configured, installed, storeUrl } = connection;
  // Only admins get this page, and every admin gets the ID.
  const connectionId = connection.connectionId ?? "";
  const { save, saves, saving, shown } = useAutoSave();
  const [settings, setSettings] = React.useState<TeamsSettings>();
  const [error, setError] = React.useState<TranslationKey>();
  const [attempt, setAttempt] = React.useState(0);
  const [pending, setPending] = React.useState<AccessChange & { limits: boolean; settle: (saved: boolean) => void }>();

  React.useEffect(() => {
    if (!configured) return;
    let current = true;
    void readTeamsSettings(orgId).then(response => {
      if (!current) return;
      const next = response.status === 200 ? parseTeamsSettings(response.body) : null;
      // A retry is for the channels only. The lists here may be newer than what it read.
      setSettings(known => (known && next ? { ...known, channels: next.channels } : known ?? next ?? undefined));
      setError(next ? undefined : errorCopyKey(response.status === 200 ? "invalid_response" : response.body.error ?? { status: response.status }));
    });
    return () => { current = false; };
  }, [orgId, configured, attempt]);

  // A 409 means Teams was connected again meanwhile: read everything for the new connection.
  async function change(control: string, value: unknown, request: Parameters<typeof save>[2], apply: () => void) {
    const status = await save(control, value, async () => {
      const response = await request();
      if (response.status === 409) {
        // The page is about to change, and a word beside the control would go with it.
        toast.error(t(errorCopyKey(response.body.error ?? { status: 409 })));
        retry();
      }
      return response;
    }, apply);
    return status === 200;
  }

  function changeSwitch(access: Parameters<typeof updateTeamsAccess>[2]) {
    const [[control, value]] = Object.entries(access);
    void change(control, value, () => updateTeamsAccess(orgId, connectionId, access), () => update(access));
  }

  function changeSettings(control: string, value: unknown, request: TeamsSettingsChange, apply: (current: TeamsSettings) => TeamsSettings) {
    return change(control, value, () => updateTeamsSettings(orgId, connectionId, request), () => setSettings(current => current && apply(current)));
  }

  function savePeople({ emails, access }: AccessChange) {
    // The list it was done in says how it went.
    const list = access === "block" || (!access && settings?.access.blocked.includes(emails[0])) ? "blocked" : "allowed";
    return changeSettings(list, emails, { emails, access }, current => {
      const without = (list: string[]) => list.filter(email => !emails.includes(email));
      const { allowed, blocked } = current.access;
      return { ...current, access: {
        allowed: [...without(allowed), ...(access === "allow" ? emails : [])].sort(),
        blocked: [...without(blocked), ...(access === "block" ? emails : [])].sort(),
      } };
    });
  }

  // Starting or ending the limit changes access for everyone else, so confirm those two only.
  async function changePeople(people: AccessChange) {
    if (!settings) return false;
    const { allowed } = settings.access;
    const starts = people.access === "allow" && !allowed.length;
    const ends = people.access !== "allow" && allowed.length > 0 && allowed.every(email => people.emails.includes(email));
    if (!starts && !ends) return savePeople(people);
    return new Promise<boolean>(settle => setPending({ ...people, limits: starts, settle }));
  }

  const allowAutoJoin = shown("allowAutoJoin", connection.allowAutoJoin);
  return (
    <>
      <ConnectionSection id="teams" name={t("teamsOrganization")} connection={connection} disconnectHint={t("teamsDisconnectHint")}
        detail={(
          <>
            {connection.tenantId ? <p className="break-words">{t("teamsTenant", { id: connection.tenantId })}</p> : null}
            {configured ? null : <p className="text-foreground">{t("teamsDisabled")}</p>}
          </>
        )}
        disconnect={async () => {
          const response = await disconnectTeamsConnection(orgId, connectionId);
          if (response.status === 409) retry();
          return response;
        }}>
        {configured ? (
          <div className="space-y-4 px-5 py-4 text-2sm text-muted-foreground">
            {installed || storeUrl ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
                <div className="min-w-0 flex-1 space-y-1">
                  {installed ? <ChannelConnected label={t("teamsInstalled")} /> : <p className="text-sm font-medium text-foreground">{t("teamsNotInstalled")}</p>}
                  <p>{t(installed ? "teamsInstalledHint" : "teamsWaitingHint")}</p>
                </div>
                <TeamsAppLink orgId={orgId} storeUrl={storeUrl} className={buttonVariants({ variant: installed ? "outline" : "default", size: "sm" })} />
              </div>
            ) : <TeamsInstallSteps orgId={orgId} />}
            {installed ? <TeamsInstallForEveryone className="border-t border-border pt-4" /> : null}
            <p className="border-t border-border pt-4">{t(storeUrl ? "teamsChatHint" : "teamsInstallHint")}</p>
          </div>
        ) : null}
      </ConnectionSection>

      {configured ? (
        <>
          <SettingsSection title={t("chatAppAccess")}>
            <div className={settingsPanel}>
              <SwitchRow label={t("teamsAutoJoin")} hint={t(allowAutoJoin ? "teamsAutoJoinOn" : "teamsAutoJoinOff")}
                checked={allowAutoJoin} disabled={saving("allowAutoJoin")} save={saves.allowAutoJoin} onChange={value => changeSwitch({ allowAutoJoin: value })} />
              {settings ? (
                <>
                  <People label={t("teamsAccessAllowed")} hint={t("teamsAccessAdmins")} emails={settings.access.allowed} empty={t("teamsAccessEveryone")}
                    disabled={saving("allowed") || saving("blocked")} save={saves.allowed} onAdd={emails => changePeople({ emails, access: "allow" })}
                    onRemove={email => void changePeople({ emails: [email], access: null })} />
                  <People label={t("teamsAccessBlocked")} emails={settings.access.blocked} empty={t("teamsAccessNobody")}
                    disabled={saving("allowed") || saving("blocked")} save={saves.blocked} onAdd={emails => changePeople({ emails, access: "block" })}
                    onRemove={email => void changePeople({ emails: [email], access: null })} />
                </>
              ) : error ? null : <div className="px-5 py-4"><Skeleton className="h-9 w-full" /></div>}
              {connection.externalRooms ? (
                <SwitchRow label={t("teamsExternalConnections")} hint={t("teamsExternalConnectionsHint")}
                  checked={shown("allowExternalConnections", connection.allowExternalConnections)} disabled={saving("allowExternalConnections")} save={saves.allowExternalConnections}
                  onChange={value => changeSwitch({ allowExternalConnections: value })} />
              ) : null}
              {connection.fileReadConfigured || connection.fileReadEnabled ? (
                <SettingRow control="button" save={{ state: saves.files }} label={t(connection.fileReadEnabled ? "teamsFileReadOn" : "teamsFileReadOff")} hint={(
                  <div className="space-y-1">
                    <p>{t("teamsFileReadScope")}</p>
                    <p>{t("teamsFileReadFallback")}</p>
                    {connection.fileReadEnabled ? <p>{t("teamsFileReadRevoke")}</p> : null}
                  </div>
                )}>
                  {connection.fileReadEnabled ? (
                    <Button variant="outline" size="sm" disabled={saving("files")} onClick={() => void change("files", false,
                      () => disableTeamsFileReading(orgId, connectionId), () => update({ fileReadEnabled: false }))}>
                      {t("teamsFileReadDisable")}
                    </Button>
                  ) : (
                    <form method="post" action="/api/teams/files/consent">
                      <input type="hidden" name="orgId" value={orgId} />
                      <input type="hidden" name="connectionId" value={connectionId} />
                      <Button type="submit" variant="outline" size="sm">{t("teamsFileReadEnable")}</Button>
                    </form>
                  )}
                </SettingRow>
              ) : null}
            </div>
            {error && !settings ? <PageLoadError message={t(error)} onRetry={() => { setError(undefined); setAttempt(value => value + 1); }} /> : null}
          </SettingsSection>

          {settings ? (
            <Channels settings={settings} saves={saves} saving={saving} shown={shown} onRetry={() => setAttempt(value => value + 1)}
              onChange={(channelId, defaultModel) => void changeSettings(channelId, defaultModel, { channelId, defaultModel }, current => ({ ...current,
                channels: current.channels?.map(item => item.id === channelId ? { ...item, defaultModel } : item) ?? null }))} />
          ) : null}
          <p className="text-2sm text-muted-foreground">{teamsAiNotice[locale]}</p>
        </>
      ) : null}

      <AlertDialog open={!!pending} onOpenChange={open => { if (!open) { pending?.settle(false); setPending(undefined); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.limits ? t("teamsAccessLimitTitle", { count: pending.emails.length }) : t("teamsAccessOpenTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t(pending?.limits ? "teamsAccessLimitHint" : "teamsAccessOpenHint")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (pending) void savePeople(pending).then(pending.settle);
              setPending(undefined);
            }}>{t(pending?.limits ? "teamsAccessLimit" : "teamsAccessOpen")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The default model of each channel Waka is in. */
function Channels({ settings: { channels, catalog }, saves, saving, shown, onChange, onRetry }: {
  settings: TeamsSettings;
  saves: ReturnType<typeof useAutoSave>["saves"];
  saving: ReturnType<typeof useAutoSave>["saving"];
  shown: ReturnType<typeof useAutoSave>["shown"];
  onChange(channelId: string, model: string | null): void;
  onRetry(): void;
}) {
  const { t } = useLocale();
  const [query, setQuery] = React.useState("");
  const wanted = query.trim().toLowerCase();
  const matches = channels?.filter(channel => !wanted || `${channel.teamName} ${channel.name}`.toLowerCase().includes(wanted));
  return (
    <SettingsSection title={t("chatAppChannels")} hint={catalog.length ? t("teamsModelsTitle") : undefined}
      actions={channels && channels.length > 8 ? (
        <SearchInput value={query} onChange={event => setQuery(event.target.value)}
          placeholder={t("slackChannelsFilterPlaceholder")} wrapperClassName="sm:w-56" className="h-9" />
      ) : null}>
      {!catalog.length ? <p className="text-sm text-muted-foreground">{t("modelSingleEndpoint")}</p>
        : !matches ? <PageLoadError message={t("teamsChannelsUnavailable")} onRetry={onRetry} />
        : !channels?.length ? <p className="text-sm text-muted-foreground">{t("teamsChannelsEmpty")}</p>
        : !matches.length ? <p className="text-sm text-muted-foreground">{t("slackChannelsNoMatches")}</p> : (
          <div className={settingsPanel}>
            {matches.map(({ id, name, teamName, defaultModel }) => (
              <SettingRow key={id} label={name} hint={teamName} save={{ state: saves[id] }}>
                <ModelPicker label={`${t("modelChannel")}: ${teamName} › ${name}`} catalog={catalog} inherit={t("modelInherit")}
                  value={shown(id, defaultModel)} disabled={saving(id)} onChange={model => onChange(id, model)} />
              </SettingRow>
            ))}
          </div>
        )}
    </SettingsSection>
  );
}

function People({ label, hint, emails, empty, disabled, save, onAdd, onRemove }: {
  label: string;
  hint?: string;
  emails: string[];
  empty: string;
  disabled: boolean;
  save: SettingSave | undefined;
  onAdd: (emails: string[]) => Promise<boolean>;
  onRemove: (email: string) => void;
}) {
  const { t } = useLocale();
  const id = React.useId();
  const [draft, setDraft] = React.useState("");
  const [invalid, setInvalid] = React.useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const added = parseEmails(draft);
    setInvalid(!added);
    if (added && await onAdd(added)) setDraft("");
  }

  return (
    <div className="space-y-3 px-5 py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2">
            <label htmlFor={id} className="block text-sm font-medium text-foreground">{label}</label>
            <SaveStatus state={save} />
          </div>
          {hint ? <p id={id + "-hint"} className="text-2sm text-muted-foreground">{hint}</p> : null}
        </div>
        <form onSubmit={submit} noValidate className="flex w-full gap-2 sm:w-[380px]">
          <Input id={id} type="text" inputMode="email" autoComplete="off" placeholder="name@company.com" value={draft} disabled={disabled}
            aria-invalid={invalid} aria-describedby={invalid ? id + "-error" : hint ? id + "-hint" : undefined}
            onChange={event => { setDraft(event.target.value); setInvalid(false); }} />
          <Button type="submit" variant="outline" disabled={disabled || !draft.trim()}>{t("teamsAccessAdd")}</Button>
        </form>
      </div>
      {invalid ? <p id={id + "-error"} role="alert" className="text-2sm text-destructive">{t("teamsAccessInvalid")}</p>
        // What they typed is still there to add again.
        : save?.status === "failed" ? <SaveFailure state={{ status: "failed", reason: t("settingNotSaved", { reason: save.reason }) }} /> : null}
      {emails.length ? (
        <ul aria-label={label} className="flex max-h-60 flex-wrap gap-1.5 overflow-y-auto">
          {emails.map(email => (
            <li key={email} className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted py-1 pr-1 pl-3 text-2sm text-foreground">
              <span className="truncate">{email}</span>
              <button type="button" disabled={disabled} aria-label={t("teamsAccessRemove", { email })} onClick={() => onRemove(email)}
                className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="text-2sm text-muted-foreground">{empty}</p>}
    </div>
  );
}
