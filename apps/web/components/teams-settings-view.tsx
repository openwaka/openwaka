"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { ModelPicker } from "@/components/model-picker";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import { SettingRow, SettingsSection, settingsPanel } from "@/components/settings-panel";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { readTeamsSettings, updateTeamsSettings, type TeamsSettingsChange } from "@/lib/api/real-client";
import { useDemo } from "@/lib/state";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { parseEmails, parseTeamsSettings, type TeamsSettings } from "@/lib/teams-settings-view";

export function TeamsSettingsView() {
  const { organizationId, canManageOrg } = useDemo();
  const { t } = useLocale();
  return (
    <div className="mx-auto w-full max-w-[896px] space-y-6 pb-24">
      <div className="space-y-3">
        <Link href="/channels"
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground">
          <ArrowLeft className="size-3.5" aria-hidden />
          <span>{t("slackChannelsBack")}</span>
        </Link>
        <PageHeader title="Microsoft Teams" />
      </div>
      {!organizationId ? <Skeleton className="h-64 rounded-xl" />
        : canManageOrg ? <Settings key={organizationId} orgId={organizationId} />
        : <Notice text={t("slackChannelsAdminOnlyTitle")} />}
    </div>
  );
}

function Notice({ text }: { text: string }) {
  const { t } = useLocale();
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-6">
      <p className="text-[15px] font-medium text-foreground">{text}</p>
      <Link href="/channels" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>{t("slackChannelsBackToApps")}</Link>
    </section>
  );
}

type State = { settings?: TeamsSettings; missing?: boolean; error?: TranslationKey };
type AccessChange = { emails: string[]; access: "allow" | "block" | null };

function Settings({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const [state, setState] = React.useState<State>({});
  const [attempt, setAttempt] = React.useState(0);
  const [saving, setSaving] = React.useState(false);
  const [pending, setPending] = React.useState<AccessChange & { limits: boolean; settle: (saved: boolean) => void }>();
  const [query, setQuery] = React.useState("");
  const { settings } = state;

  React.useEffect(() => {
    let current = true;
    void readTeamsSettings(orgId).then(response => {
      if (!current) return;
      const next = response.status === 200 ? parseTeamsSettings(response.body) : null;
      if (next) setState({ settings: next });
      else if (response.status === 404) setState({ missing: true });
      else setState({ error: errorCopyKey(response.body.error ?? { status: response.status }) });
    });
    return () => { current = false; };
  }, [orgId, attempt]);

  async function save(change: TeamsSettingsChange, apply: (settings: TeamsSettings) => TeamsSettings) {
    if (!settings || saving) return false;
    setSaving(true);
    const response = await updateTeamsSettings(orgId, settings.connectionId, change);
    setSaving(false);
    if (response.status !== 200) {
      toast.error(t(errorCopyKey(response.body.error ?? { status: response.status })));
      if (response.status === 409) setAttempt(value => value + 1);
      return false;
    }
    setState({ settings: apply(settings) });
    toast.success(t("teamsSettingsSaved"));
    return true;
  }

  function saveAccess({ emails, access }: AccessChange) {
    return save({ emails, access }, current => {
      const without = (list: string[]) => list.filter(email => !emails.includes(email));
      const { allowed, blocked } = current.access;
      return { ...current, access: {
        allowed: [...without(allowed), ...(access === "allow" ? emails : [])].sort(),
        blocked: [...without(blocked), ...(access === "block" ? emails : [])].sort(),
      } };
    });
  }

  // Starting or ending the limit changes access for everyone else, so confirm those two only.
  async function changeAccess(change: AccessChange) {
    if (!settings) return false;
    const { allowed } = settings.access;
    const starts = change.access === "allow" && !allowed.length;
    const ends = change.access !== "allow" && allowed.length > 0 && allowed.every(email => change.emails.includes(email));
    if (!starts && !ends) return saveAccess(change);
    return new Promise<boolean>(settle => setPending({ ...change, limits: starts, settle }));
  }

  if (state.missing) return <Notice text={t("teamsNotConnected")} />;
  if (state.error) return <PageLoadError message={t(state.error)} onRetry={() => { setState({}); setAttempt(value => value + 1); }} />;
  if (!settings) return <Skeleton className="h-64 rounded-xl" />;
  const { access, channels, catalog } = settings;
  const wanted = query.trim().toLowerCase();
  const shown = channels?.filter(channel => !wanted || `${channel.teamName} ${channel.name}`.toLowerCase().includes(wanted));
  return (
    <>
      <SettingsSection title={t("teamsAccessTitle")}>
        <div className={settingsPanel}>
          <People label={t("teamsAccessAllowed")} emails={access.allowed} empty={t("teamsAccessEveryone")} disabled={saving}
            onAdd={emails => changeAccess({ emails, access: "allow" })} onRemove={email => changeAccess({ emails: [email], access: null })} />
          <People label={t("teamsAccessBlocked")} emails={access.blocked} empty={t("teamsAccessNobody")} disabled={saving}
            onAdd={emails => changeAccess({ emails, access: "block" })} onRemove={email => changeAccess({ emails: [email], access: null })} />
        </div>
        <p className="text-[13px] text-muted-foreground">{t("teamsAccessAdmins")}</p>
      </SettingsSection>

      <SettingsSection title={t("teamsModelsTitle")}>
        {!catalog.length ? <p className="text-sm text-muted-foreground">{t("modelSingleEndpoint")}</p>
          : !channels || !shown ? <PageLoadError message={t("teamsChannelsUnavailable")} onRetry={() => setAttempt(value => value + 1)} />
          : !channels.length ? <p className="text-sm text-muted-foreground">{t("teamsChannelsEmpty")}</p> : (
            <>
              {channels.length > 8 && <SearchInput value={query} onChange={event => setQuery(event.target.value)}
                placeholder={t("slackChannelsFilterPlaceholder")} wrapperClassName="sm:w-56" className="h-9" />}
              {!shown.length ? <p className="text-sm text-muted-foreground">{t("slackChannelsNoMatches")}</p> : (
                <div className={settingsPanel}>
                  {shown.map(channel => {
                    const { name } = channel;
                    return (
                      <SettingRow key={channel.id} label={name} hint={channel.teamName}>
                        <ModelPicker label={`${t("modelChannel")}: ${channel.teamName} › ${name}`} catalog={catalog} inherit={t("modelInherit")}
                          value={channel.defaultModel} disabled={saving}
                          onChange={defaultModel => void save({ channelId: channel.id, defaultModel }, current => ({ ...current,
                            channels: current.channels?.map(item => item.id === channel.id ? { ...item, defaultModel } : item) ?? null }))} />
                      </SettingRow>
                    );
                  })}
                </div>
              )}
            </>
          )}
      </SettingsSection>

      <AlertDialog open={!!pending} onOpenChange={open => { if (!open) { pending?.settle(false); setPending(undefined); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pending?.limits ? t("teamsAccessLimitTitle", { count: pending.emails.length }) : t("teamsAccessOpenTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t(pending?.limits ? "teamsAccessLimitHint" : "teamsAccessOpenHint")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={saving} onClick={() => {
              if (pending) void saveAccess(pending).then(pending.settle);
              setPending(undefined);
            }}>{t(pending?.limits ? "teamsAccessLimit" : "teamsAccessOpen")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function People({ label, emails, empty, disabled, onAdd, onRemove }: {
  label: string;
  emails: string[];
  empty: string;
  disabled: boolean;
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
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-6">
        <label htmlFor={id} className="min-w-0 flex-1 text-sm font-medium text-foreground">{label}</label>
        <form onSubmit={submit} noValidate className="flex w-full gap-2 sm:w-[380px]">
          <Input id={id} type="text" inputMode="email" autoComplete="off" placeholder="name@company.com" value={draft} disabled={disabled}
            aria-invalid={invalid} aria-describedby={invalid ? id + "-error" : undefined}
            onChange={event => { setDraft(event.target.value); setInvalid(false); }} />
          <Button type="submit" variant="outline" disabled={disabled || !draft.trim()}>{t("teamsAccessAdd")}</Button>
        </form>
      </div>
      {invalid ? <p id={id + "-error"} role="alert" className="text-[13px] text-destructive">{t("teamsAccessInvalid")}</p> : null}
      {emails.length ? (
        <ul aria-label={label} className="flex max-h-60 flex-wrap gap-1.5 overflow-y-auto">
          {emails.map(email => (
            <li key={email} className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted py-1 pr-1 pl-2.5 text-[13px] text-foreground">
              <span className="truncate">{email}</span>
              <button type="button" disabled={disabled} aria-label={t("teamsAccessRemove", { email })} onClick={() => onRemove(email)}
                className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="text-[13px] text-muted-foreground">{empty}</p>}
    </div>
  );
}
