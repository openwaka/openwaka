"use client";

import * as React from "react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Hash, Lock, RotateCw, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import { ChannelSettingsPage, ConnectionSection, type ChannelSettingsProps } from "@/components/channel-settings";
import { ModelPicker } from "@/components/model-picker";
import { PageLoadError, SearchInput } from "@/components/page-header";
import { SettingsSection, settingsPanel, SwitchRow } from "@/components/settings-panel";
import { SlackChannelOnboardingDialog } from "@/components/slack-channel-onboarding-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { rememberSlackStart } from "@/lib/analytics/slack-interactions";
import { readSlackChannels, readSlackConnection, unbindOrgChannel, updateSlackChannels, updateSlackTeamAccounts } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { modelDisplayName, type ModelOption } from "@/lib/model-catalog";
import {
  filterSlackChannels,
  normalizeChannelPolicy,
  openedPermissions,
  parseSlackChannelsResponse,
  policyAfterSave,
  type SlackChannelFilterTab,
  type SlackChannelPolicy,
  type SlackChannelsResponse,
  type SlackManagedChannel,
  type SlackPostMode,
} from "@/lib/slack-channels-view-model";
import { parseSlackConnection, type SlackConnection } from "@/lib/slack-connection-view";
import { slackReplyCopy } from "@waka/protocol/slack-reply-copy";
import { useAutoSave } from "@/lib/use-auto-save";

/** Same solid destructive confirm style used across Waka confirmation dialogs. */
const DESTRUCTIVE_ACTION =
  "bg-destructive text-destructive-foreground [background-image:none] hover:bg-destructive/90";

/** `/channels/slack`: what Manage opens for Slack. */
export function SlackChannelsView() {
  return <ChannelSettingsPage id="slack" read={readSlackConnection} parse={parseSlackConnection} Sections={SlackSections} />;
}

function SlackSections({ orgId, connection, update }: ChannelSettingsProps<SlackConnection>) {
  const { t, locale } = useLocale();
  const reply = slackReplyCopy[locale];
  const { save, saving, shown } = useAutoSave();
  // Which switch is being turned on. It stays while the confirmation closes, so its text does not change on the way out.
  const [asked, setAsked] = React.useState<"replyWithoutMention" | "allowExternalChannels" | "defaultAllowExternalPrompt">("replyWithoutMention");
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const replyAll = shown("replyWithoutMention", connection.replyWithoutMention);
  const allowExternal = shown("allowExternalChannels", connection.allowExternalChannels);
  const defaultExternalPrompt = shown("defaultAllowExternalPrompt", connection.defaultAllowExternalPrompt);

  function saveSwitch(change: { replyWithoutMention: boolean } | { allowExternalChannels: boolean } | { defaultAllowExternalPrompt: boolean }) {
    const [[control, value]] = Object.entries(change);
    void save(control, value, () => updateSlackChannels(orgId, change), () => update(change));
  }

  function askFirst(control: typeof asked) {
    setAsked(control);
    setConfirmOpen(true);
  }

  return (
    <>
      <ConnectionSection id="slack" name={connection.workspaceName ?? "Slack"} connection={connection}
        action={connection.installUrl ? (
          // Slack grants new permissions only when the app is added again. Settings stay as they are.
          <a href={connection.installUrl} onClick={() => rememberSlackStart(orgId, "channels")} className={buttonVariants({ variant: "outline", size: "sm" })}>
            {t("slackReconnect")}
          </a>
        ) : null}
        disconnectHint={t("slackDisconnectHint")} disconnect={() => unbindOrgChannel(orgId, "slack")} />

      <SettingsSection title={t("chatAppAccess")}>
        <div className={settingsPanel}>
          <SwitchRow label={t("slackTeamAccounts")} hint={t("slackTeamAccountsHint")}
            checked={shown("allowTeamAccountsInChannels", connection.allowTeamAccountsInChannels)} disabled={saving("allowTeamAccountsInChannels")}
            onChange={value => void save("allowTeamAccountsInChannels", value, () => updateSlackTeamAccounts(orgId, value),
              () => update({ allowTeamAccountsInChannels: value }))} />
          {/* Turning these on costs credits in every internal channel or resumes Waka in every external one, so both ask first. */}
          <SwitchRow label={reply.allTitle} hint={reply.allNote} checked={replyAll} disabled={saving("replyWithoutMention")}
            onChange={value => (value ? askFirst("replyWithoutMention") : saveSwitch({ replyWithoutMention: false }))} />
          {connection.externalPermissionsEnabled ? (
            <>
              <SwitchRow label={t("slackChannelsKillSwitchTitle")} hint={t("slackChannelsKillSwitchDesc")}
                checked={allowExternal} disabled={saving("allowExternalChannels")}
                onChange={value => (value ? askFirst("allowExternalChannels") : saveSwitch({ allowExternalChannels: false }))} />
              <SwitchRow label={t("slackChannelsDefaultExternalPromptTitle")} hint={t("slackChannelsDefaultExternalPromptDesc")}
                checked={defaultExternalPrompt} disabled={saving("defaultAllowExternalPrompt")}
                onChange={value => (value ? askFirst("defaultAllowExternalPrompt") : saveSwitch({ defaultAllowExternalPrompt: false }))} />
            </>
          ) : null}
        </div>
      </SettingsSection>

      <Channels orgId={orgId} workspace={connection.workspaceName ?? "Slack"} showPosting={connection.externalPermissionsEnabled}
        allowExternal={allowExternal} defaultExternalPrompt={defaultExternalPrompt} replyAll={replyAll} />

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="sm:max-w-[440px]">
          <AlertDialogHeader>
            <AlertDialogTitle className={asked === "defaultAllowExternalPrompt" ? "text-destructive" : undefined}>
              {asked === "replyWithoutMention"
                ? reply.allTitle
                : asked === "defaultAllowExternalPrompt"
                  ? t("slackChannelsDefaultExternalPromptTitle")
                  : t("slackChannelsKillSwitchTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {asked === "replyWithoutMention"
                ? reply.allNote
                : asked === "defaultAllowExternalPrompt"
                  ? t("slackChannelsDefaultExternalPromptConfirm")
                  : t("slackChannelsResumeConfirm")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={asked === "defaultAllowExternalPrompt" ? DESTRUCTIVE_ACTION : undefined}
              onClick={() => {
                setConfirmOpen(false);
                saveSwitch(
                  asked === "replyWithoutMention"
                    ? { replyWithoutMention: true }
                    : asked === "defaultAllowExternalPrompt"
                      ? { defaultAllowExternalPrompt: true }
                      : { allowExternalChannels: true },
                );
              }}
            >
              {t("routineTurnOn")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The channels Waka has joined, with a dialog for each channel's own settings. */
function Channels({ orgId, workspace, showPosting, allowExternal, defaultExternalPrompt, replyAll }: {
  orgId: string; workspace: string; showPosting: boolean; allowExternal: boolean; defaultExternalPrompt: boolean; replyAll: boolean;
}) {
  const { t, locale } = useLocale();
  const reply = slackReplyCopy[locale];
  const { save, saving, shown, busy } = useAutoSave();
  const [data, setData] = React.useState<SlackChannelsResponse>();
  const [error, setError] = React.useState<TranslationKey>();
  const [attempt, setAttempt] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);
  const [showPicker, setShowPicker] = React.useState(false);
  const [tab, setTab] = React.useState<SlackChannelFilterTab>("external");
  const [query, setQuery] = React.useState("");
  const [editing, setEditing] = React.useState<string>();

  React.useEffect(() => {
    let cancelled = false;
    void readSlackChannels(orgId).then((result) => {
      if (cancelled) return;
      const next = result.status === 200 ? parseSlackChannelsResponse(result.body) : null;
      setRefreshing(false);
      setData(next ?? undefined);
      setError(next ? undefined : errorCopyKey(result.status === 200 ? "invalid_response" : result.body.error ?? { status: result.status }));
      if (next && !(showPosting && next.channels.some((channel) => channel.isExternal))) setTab("all");
    });
    return () => { cancelled = true; };
  }, [orgId, attempt, showPosting]);

  const reload = () => {
    setRefreshing(true);
    setAttempt((value) => value + 1);
  };

  const control = (channelId: string, field: string) => `${channelId}:${field}`;

  /** Saves one control of the channel dialog. */
  function saveChannel(channelId: string, change: Partial<SlackChannelPolicy>) {
    const [[field, value]] = Object.entries(change);
    void save(control(channelId, field), value, () => updateSlackChannels(orgId, { updates: [{ channelId, ...change }] }), (body) => {
      setData((current) => current && {
        ...current,
        channels: current.channels.map((item) => (item.id === channelId ? { ...item, policy: policyAfterSave(item, change, body) } : item)),
      });
    });
  }

  function effectivePolicy(channel: SlackManagedChannel): SlackChannelPolicy {
    if (!channel.isExternal) return channel.policy;
    const allowExternalPrompt = channel.policy.allowExternalPromptOverride ?? defaultExternalPrompt;
    return normalizeChannelPolicy({ ...channel.policy, allowExternalPrompt });
  }

  function channelStatus(channel: SlackManagedChannel, policy: SlackChannelPolicy) {
    const replies = !channel.isExternal && (policy.replyWithoutMention ?? replyAll);
    return {
      replyNote: replies ? reply.replies : replyAll && !channel.isExternal ? reply.needsMention : null,
      isException: channel.isExternal
        ? showPosting && policy.allowExternalPrompt !== defaultExternalPrompt
        : replies !== replyAll,
    };
  }

  const channels = data?.channels ?? [];
  const catalog = data?.catalog ?? [];
  const showModels = catalog.length > 0;
  const externalCount = channels.filter((channel) => channel.isExternal).length;
  const filteredChannels = filterSlackChannels(channels, query, tab);
  const editingChannel = channels.find((channel) => channel.id === editing);

  return (
    <SettingsSection
      title={t("chatAppChannels")}
      actions={data ? (
        <>
          <Button type="button" size="sm" disabled={refreshing} onClick={() => setShowPicker(true)}>{t("slackJoinOpen")}</Button>
          {/* A list read before a save finished would bring the old settings back, so the two never overlap. */}
          <Button type="button" variant="outline" size="sm" disabled={refreshing || busy} onClick={reload}>
            <RotateCw className={cn("size-3.5", refreshing && "motion-safe:animate-spin")} aria-hidden />
            {t("slackChannelsRefresh")}
          </Button>
        </>
      ) : null}
    >
      {showPicker ? (
        <SlackChannelOnboardingDialog surface="settings" orgId={orgId} workspace={workspace} onClose={() => setShowPicker(false)}
          onJoined={() => { setTab("all"); setQuery(""); reload(); }} />
      ) : null}
      {error ? (
        <PageLoadError message={t(error)} onRetry={() => { setError(undefined); reload(); }} />
      ) : !data ? (
        <ChannelsSkeleton />
      ) : (
        <>
          {!showModels && <p className="text-sm text-muted-foreground">{t("modelSingleEndpoint")}</p>}
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex flex-col gap-3 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <Tabs value={tab} onValueChange={(next) => setTab(next as SlackChannelFilterTab)}>
                <TabsList>
                  <TabsTrigger value="external" className="tabular-nums">
                    {t("slackChannelsTabExternal", { count: externalCount })}
                  </TabsTrigger>
                  <TabsTrigger value="all" className="tabular-nums">
                    {t("slackChannelsTabAll", { count: channels.length })}
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              <SearchInput
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("slackChannelsFilterPlaceholder")}
                wrapperClassName="sm:w-56"
                className="h-9"
              />
            </div>

            {tab === "external" && externalCount === 0 && !query.trim() ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium text-foreground">{t("slackChannelsNoExternalTitle")}</p>
                <p className="mx-auto mt-1 max-w-md text-2sm text-muted-foreground">
                  {t("slackChannelsNoExternalDesc")}
                </p>
              </div>
            ) : filteredChannels.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-muted-foreground">
                {t("slackChannelsNoMatches")}
              </div>
            ) : (
              <>
                {/* Desktop table */}
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-background/60 hover:bg-background/60">
                        <TableHead className="px-4 text-2sm font-medium text-muted-foreground">
                          {t("slackChannelsColChannel")}
                        </TableHead>
                        {showModels && <TableHead className="px-4 text-2sm text-muted-foreground">{t("modelChannel")}</TableHead>}
                        {showPosting && <>
                        <TableHead className="px-4 text-2sm font-medium text-muted-foreground">
                          {t("slackChannelsColWho")}
                        </TableHead>
                        <TableHead className="px-4 text-2sm font-medium text-muted-foreground">
                          {t("slackChannelsColPosting")}
                        </TableHead>
                        </>}
                        <TableHead className="px-4 text-right text-2sm font-medium text-muted-foreground">
                          <span className="sr-only">{t("slackChannelsColAction")}</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredChannels.map((channel) => {
                        const policy = effectivePolicy(channel);
                        const paused = showPosting && channel.isExternal && !allowExternal;
                        const { replyNote, isException } = channelStatus(channel, policy);

                        return (
                          <TableRow
                            key={channel.id}
                            className="border-divider-subtle hover:bg-row-hover"
                          >
                            <TableCell className="px-4 py-3 whitespace-normal">
                              <div className="flex items-center gap-1.5">
                                {channel.isPrivate ? (
                                  <Lock className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                                ) : (
                                  <Hash className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                                )}
                                <span className="font-medium text-foreground">{channel.name}</span>
                                {isException ? <Badge variant="secondary">{reply.exception}</Badge> : null}
                              </div>
                              <p className="mt-0.5 text-2sm text-muted-foreground">
                                {channel.isExternal ? t("slackChannelsExternalLabel") : t("slackChannelsInternalLabel")}
                                {paused ? ` · ${t("slackChannelsPausedShort")}` : replyNote ? ` · ${replyNote}` : ""}
                              </p>
                            </TableCell>

                            {showModels && <TableCell className="px-4 py-3 text-muted-foreground">
                              {policy.defaultModel ? modelDisplayName(policy.defaultModel) : t("modelInherit")}
                            </TableCell>}
                            {showPosting && <>
                            <TableCell className={cn("px-4 py-3", paused && "opacity-55")}>
                              <WhoCell channel={channel} policy={policy} t={t} />
                            </TableCell>

                            <TableCell className={cn("px-4 py-3", paused && "opacity-55")}>
                              <PostModeCell
                                isExternal={channel.isExternal}
                                policy={policy}
                                t={t}
                              />
                            </TableCell>

                            </>}
                            <TableCell className="px-4 py-3 text-right">
                              {showModels || !channel.isExternal || showPosting ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={(!showModels && paused) || refreshing}
                                  onClick={() => setEditing(channel.id)}
                                >
                                  {t("slackChannelsEdit")}
                                </Button>
                              ) : (
                                <span className="text-2sm text-subtle-foreground">
                                  {t("slackChannelsManagedAuto")}
                                </span>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                {/* Mobile stacked rows */}
                <ul className="divide-y divide-divider-subtle md:hidden">
                  {filteredChannels.map((channel) => {
                    const policy = effectivePolicy(channel);
                    const paused = showPosting && channel.isExternal && !allowExternal;
                    const { replyNote, isException } = channelStatus(channel, policy);

                    return (
                      <li
                        key={channel.id}
                        className="space-y-3 px-4 py-3"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              {channel.isPrivate ? (
                                <Lock className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                              ) : (
                                <Hash className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                              )}
                              <span className="truncate font-medium text-foreground">{channel.name}</span>
                              {isException ? <Badge variant="secondary">{reply.exception}</Badge> : null}
                            </div>
                            <p className="mt-0.5 text-2sm text-muted-foreground">
                              {channel.isExternal ? t("slackChannelsExternalLabel") : t("slackChannelsInternalLabel")}
                              {paused ? ` · ${t("slackChannelsPausedShort")}` : replyNote ? ` · ${replyNote}` : ""}
                            </p>
                          </div>

                          {showModels || !channel.isExternal || showPosting ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={(!showModels && paused) || refreshing}
                              onClick={() => setEditing(channel.id)}
                            >
                              {t("slackChannelsEdit")}
                            </Button>
                          ) : (
                            <span className="shrink-0 text-2sm text-subtle-foreground">
                              {t("slackChannelsManagedAuto")}
                            </span>
                          )}
                        </div>

                        {showModels && <p className="flex justify-between gap-3 text-2sm">
                          <span className="text-muted-foreground">{t("modelChannel")}</span>
                          {policy.defaultModel ? modelDisplayName(policy.defaultModel) : t("modelInherit")}
                        </p>}
                        {showPosting && <dl className={cn("grid grid-cols-1 gap-2 text-2sm", paused && "opacity-55")}>
                          <div className="flex items-baseline justify-between gap-3">
                            <dt className="text-muted-foreground">{t("slackChannelsColWho")}</dt>
                            <dd className="text-right">
                              <WhoCell channel={channel} policy={policy} t={t} align="right" />
                            </dd>
                          </div>
                          <div className="flex items-baseline justify-between gap-3">
                            <dt className="text-muted-foreground">{t("slackChannelsColPosting")}</dt>
                            <dd className="text-right">
                              <PostModeCell
                                isExternal={channel.isExternal}
                                policy={policy}
                                t={t}
                              />
                            </dd>
                          </div>
                        </dl>}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
          {showPosting && <p className="text-2sm text-muted-foreground">{t("slackChannelsGuardrailNote")}</p>}
        </>
      )}
      {editingChannel ? (
        <ChannelDialog key={editingChannel.id} channel={{ ...editingChannel, policy: effectivePolicy(editingChannel) }} catalog={catalog} replyAll={replyAll}
          editPosting={showPosting && allowExternal}
          saving={(field) => saving(control(editingChannel.id, field))}
          shown={(field, saved) => shown(control(editingChannel.id, field), saved)}
          onChange={(change) => saveChannel(editingChannel.id, change)} onClose={() => setEditing(undefined)} />
      ) : null}
    </SettingsSection>
  );
}

/** One channel's settings. Each saves when chosen, and asks first when outsiders or the channel get more than before. */
function ChannelDialog({ channel, catalog, replyAll, editPosting, saving, shown, onChange, onClose }: {
  channel: SlackManagedChannel;
  catalog: readonly ModelOption[];
  replyAll: boolean;
  editPosting: boolean;
  saving(field: keyof SlackChannelPolicy): boolean;
  shown<T>(field: keyof SlackChannelPolicy, saved: T): T;
  onChange(change: Partial<SlackChannelPolicy>): void;
  onClose(): void;
}) {
  const { t, locale } = useLocale();
  const reply = slackReplyCopy[locale];
  // The choice being confirmed. It stays while the confirmation closes, so its text does not change on the way out.
  const [asked, setAsked] = React.useState<{ change: Partial<SlackChannelPolicy>; opened: ReturnType<typeof openedPermissions> }>();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const showModels = catalog.length > 0;
  const { defaultModel = null, replyWithoutMention = null, allowExternalPrompt, threadReplyMode, newPostsMode } = channel.policy;
  // What is saved, with the choices whose save is still running.
  const policy = normalizeChannelPolicy({
    defaultModel: shown("defaultModel", defaultModel),
    replyWithoutMention: shown("replyWithoutMention", replyWithoutMention),
    allowExternalPrompt: shown("allowExternalPrompt", allowExternalPrompt),
    threadReplyMode: shown("threadReplyMode", threadReplyMode),
    newPostsMode: shown("newPostsMode", newPostsMode),
  });

  function choose(change: Partial<SlackChannelPolicy>) {
    const opened = openedPermissions(policy, change);
    if (!opened.length) return onChange(change);
    setAsked({ change, opened });
    setConfirmOpen(true);
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open && !confirmOpen) onClose(); }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1.5 pr-8">
              {channel.isPrivate ? (
                <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <Hash className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="truncate">{channel.name}</span>
            </DialogTitle>
            <DialogDescription>{!channel.isExternal ? t("slackChannelsInternalLabel") : editPosting ? t("slackChannelsEditSubtitle") : t("modelChannels")}</DialogDescription>
          </DialogHeader>

          {showModels && <div className="space-y-2">
            <p className="text-2sm font-medium">{t("modelChannel")}</p>
            <ModelPicker label={t("modelChannel")} catalog={catalog} inherit={t("modelInherit")}
              value={policy.defaultModel ?? null} disabled={saving("defaultModel")} onChange={defaultModel => choose({ defaultModel })} />
          </div>}
          {!channel.isExternal && (
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <p className="text-2sm font-medium">{reply.title}</p>
                <p id="slack-reply-cost" className="text-2sm leading-snug text-muted-foreground">{reply.cost}</p>
              </div>
              <Switch
                aria-label={reply.title}
                aria-describedby="slack-reply-cost"
                checked={policy.replyWithoutMention ?? replyAll}
                disabled={saving("replyWithoutMention")}
                onCheckedChange={checked => choose({ replyWithoutMention: checked })}
              />
            </div>
          )}
          {channel.isExternal && editPosting && <div className="space-y-4">
            {/* Control 1: Who can prompt */}
            <div className="space-y-2">
              <p className="text-2sm font-medium text-foreground">{t("slackChannelsColWho")}</p>
              <PolicyRadioPair
                label={t("slackChannelsColWho")}
                value={policy.allowExternalPrompt ? "external" : "members"}
                disabled={saving("allowExternalPrompt")}
                onValueChange={(next) => choose({ allowExternalPrompt: next === "external" })}
                options={[
                  {
                    value: "members",
                    title: t("slackChannelsMembersOnly"),
                    description: t("slackChannelsMembersOnlyDesc"),
                  },
                  {
                    value: "external",
                    title: t("slackChannelsPlusExternal"),
                    description: t("slackChannelsPlusExternalDesc"),
                    warn: true,
                  },
                ]}
              />
            </div>

            {/* Control 2: Unified posting mode when members-only; locked replies + new-posts control when external prompting is on */}
            {!policy.allowExternalPrompt ? (
              <div className="space-y-2">
                <p className="text-2sm font-medium text-foreground">{t("slackChannelsColPosting")}</p>
                <PolicyRadioPair
                  label={t("slackChannelsColPosting")}
                  value={policy.newPostsMode}
                  disabled={saving("threadReplyMode") || saving("newPostsMode") || saving("allowExternalPrompt")}
                  onValueChange={(next) => choose({ threadReplyMode: next as SlackPostMode, newPostsMode: next as SlackPostMode })}
                  options={[
                    {
                      value: "preview",
                      title: t("slackChannelsPreviewFirst"),
                      description: t("slackChannelsPreviewFirstPostingDesc"),
                    },
                    {
                      value: "auto",
                      title: t("slackChannelsAutoSend"),
                      description: t("slackChannelsAutoSendPostingDesc"),
                      warn: true,
                    },
                  ]}
                />
              </div>
            ) : (
              <>
                <div className="space-y-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-2sm font-medium text-foreground">{t("slackChannelsColReplies")}</p>
                    <span className="inline-flex items-center gap-1.5 text-2sm font-medium text-warning">
                      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning-dot" />
                      <span>{t("slackChannelsAutoSend")}</span>
                    </span>
                  </div>
                  <p className="text-2sm leading-snug text-warning">{t("slackChannelsAutoLockNote")}</p>
                </div>

                <div className="space-y-2">
                  <p className="text-2sm font-medium text-foreground">{t("slackChannelsColNewPosts")}</p>
                  <PolicyRadioPair
                    label={t("slackChannelsColNewPosts")}
                    value={policy.newPostsMode}
                    disabled={saving("newPostsMode") || saving("allowExternalPrompt")}
                    onValueChange={(next) => choose({ newPostsMode: next as SlackPostMode })}
                    options={[
                      {
                        value: "preview",
                        title: t("slackChannelsPreviewFirst"),
                        description: t("slackChannelsPreviewFirstPostsDesc"),
                      },
                      {
                        value: "auto",
                        title: t("slackChannelsAutoSend"),
                        description: t("slackChannelsAutoSendPostsDesc"),
                        warn: true,
                      },
                    ]}
                  />
                  {policy.newPostsMode === "preview" ? (
                    <p className="text-2sm leading-snug text-muted-foreground">
                      {t("slackChannelsPreviewPostsNote")}
                    </p>
                  ) : null}
                </div>
              </>
            )}

            {/* Amber Warning Callout */}
            {policy.allowExternalPrompt ||
            policy.threadReplyMode === "auto" ||
            policy.newPostsMode === "auto" ? (
              <div
                role="note"
                className="flex items-start gap-2 rounded-lg border border-warning-dot/40 bg-warning-bg px-4 py-3 text-2sm leading-snug text-warning"
              >
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                <p>
                  {policy.allowExternalPrompt
                    ? t("slackChannelsWarningExternal")
                    : t("slackChannelsWarningAutoSend")}
                </p>
              </div>
            ) : null}
          </div>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>{t("close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="sm:max-w-[440px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-destructive">
              {t("slackChannelsConfirmTitle", { channel: channel.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("slackChannelsConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>

          <ul className="space-y-1.5 rounded-lg border border-border bg-muted/60 px-4 py-3 text-2sm text-foreground">
            {asked?.opened.includes("allowExternalPrompt") ? (
              <li className="flex items-start gap-2">
                <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-destructive" />
                <span>{t("slackChannelsConfirmBulletExternal")}</span>
              </li>
            ) : null}
            {!asked?.opened.includes("allowExternalPrompt") &&
            asked?.opened.includes("threadReplyMode") &&
            asked?.opened.includes("newPostsMode") ? (
              <li className="flex items-start gap-2">
                <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-destructive" />
                <span>{t("slackChannelsConfirmBulletPosting")}</span>
              </li>
            ) : (
              <>
                {asked?.opened.includes("threadReplyMode") ? (
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-destructive" />
                    <span>{t("slackChannelsConfirmBulletReplies")}</span>
                  </li>
                ) : null}
                {asked?.opened.includes("newPostsMode") ? (
                  <li className="flex items-start gap-2">
                    <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-destructive" />
                    <span>{t("slackChannelsConfirmBulletPosts")}</span>
                  </li>
                ) : null}
              </>
            )}
          </ul>

          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction className={DESTRUCTIVE_ACTION} onClick={() => {
              setConfirmOpen(false);
              if (asked) onChange(asked.change);
            }}>
              {t(asked?.change.allowExternalPrompt ? "slackChannelsConfirmAllow" : "slackChannelsConfirmPost")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function WhoCell({
  channel,
  policy,
  t,
  align = "left",
}: {
  channel: SlackManagedChannel;
  policy: SlackChannelPolicy;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  align?: "left" | "right";
}) {
  if (!channel.isExternal || !policy.allowExternalPrompt) {
    return <span className="text-sm text-muted-foreground">{t("slackChannelsMembersOnly")}</span>;
  }
  return (
    <div className={cn("flex flex-col gap-0.5", align === "right" ? "items-end" : "items-start")}>
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-warning">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning-dot" />
        <span>{t("slackChannelsPlusExternal")}</span>
      </span>
    </div>
  );
}

function PostModeCell({
  isExternal,
  policy,
  t,
}: {
  isExternal: boolean;
  policy: SlackChannelPolicy;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}) {
  if (!isExternal) {
    return <span className="text-sm text-muted-foreground">{t("slackChannelsAutoSend")}</span>;
  }
  if (policy.allowExternalPrompt && policy.newPostsMode === "preview") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-warning">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning-dot" />
        <span>{t("slackChannelsRepliesAutoPostsPreview")}</span>
      </span>
    );
  }
  if (policy.newPostsMode === "auto") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-warning">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning-dot" />
        <span>{t("slackChannelsAutoSend")}</span>
      </span>
    );
  }
  return <span className="text-sm text-muted-foreground">{t("slackChannelsPreviewFirst")}</span>;
}

type PolicyRadioOption = {
  value: string;
  title: string;
  description: string;
  warn?: boolean;
  disabled?: boolean;
};

function PolicyRadioPair({
  label,
  value,
  options,
  disabled,
  onValueChange,
}: {
  label: string;
  value: string;
  options: [PolicyRadioOption, PolicyRadioOption];
  disabled: boolean;
  onValueChange: (value: string) => void;
}) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
      className="grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      {options.map((option) => (
        <Radio.Root
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          nativeButton
          render={<button type="button" />}
          className={cn(
            "flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-lg border border-input bg-card px-3 py-2 text-left transition-colors duration-150 ease-out outline-none",
            "hover:border-input-hover hover:bg-muted/40",
            "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring",
            option.warn
              ? "data-checked:border-warning-dot data-checked:bg-warning-bg/70 data-checked:hover:border-warning-dot data-checked:hover:bg-warning-bg/70"
              : "data-checked:border-primary data-checked:bg-primary/5 data-checked:hover:border-primary data-checked:hover:bg-primary/5",
            "data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
            "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          <span className="text-sm font-medium text-foreground">{option.title}</span>
          <span className="text-2sm leading-snug text-muted-foreground">{option.description}</span>
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

function ChannelsSkeleton() {
  return (
    <div aria-hidden className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <Skeleton className="h-9 w-48 rounded-lg" />
        <Skeleton className="h-9 w-56 rounded-md" />
      </div>
      <div className="divide-y divide-divider-subtle">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex items-center justify-between gap-4 p-4">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-20" />
            </div>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-14 rounded-sm" />
          </div>
        ))}
      </div>
    </div>
  );
}
