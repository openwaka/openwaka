"use client";

import * as React from "react";
import Link from "next/link";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { ArrowLeft, Hash, Loader2, Lock, RotateCw, ShieldCheck, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { ChannelLogo } from "@/components/brand-icons";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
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
import { readDiscordChannels, updateDiscordChannels } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import {
  applyPatchResponse,
  buildDraftPolicies,
  computePendingPatch,
  filterDiscordChannels,
  isPermissiveDelta,
  normalizeChannelPolicy,
  parseDiscordChannelsPatchResponse,
  parseDiscordChannelsResponse,
  policiesEqual,
  type DiscordChannelFilterTab,
  type DiscordChannelPolicy,
  type DiscordChannelScope,
  type DiscordChannelsResponse,
  type DiscordManagedChannel,
  type DiscordPostMode,
  type DiscordRole,
} from "@/lib/discord-channels-view-model";
import { useDemo } from "@/lib/state";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: DiscordChannelsResponse }
  | { status: "forbidden" }
  | { status: "not_connected" }
  | { status: "unavailable" }
  | { status: "error"; errorKey: TranslationKey };

type Translator = (key: TranslationKey, vars?: Record<string, string | number>) => string;

const DESTRUCTIVE_ACTION =
  "bg-destructive text-destructive-foreground [background-image:none] hover:bg-destructive/90";

const SAFE_EXTERNAL_DEFAULTS: DiscordChannelPolicy = {
  channelScope: "external",
  allowExternalPrompt: false,
  allowedRoleIds: null,
  threadReplyMode: "preview",
  newPostsMode: "preview",
};

/** Applies a channel scope change inside the Edit dialog, restoring safe external defaults when switching from internal. */
export function applyDiscordScopeChange(
  current: DiscordChannelPolicy,
  nextScope: DiscordChannelScope,
): DiscordChannelPolicy {
  if (nextScope === current.channelScope) return normalizeChannelPolicy(current);
  if (nextScope === "internal") {
    return normalizeChannelPolicy({ ...current, channelScope: "internal" });
  }
  return { ...SAFE_EXTERNAL_DEFAULTS };
}

/** Applies a prompt-audience change, locking thread replies to auto-send when external prompts are enabled. */
export function applyDiscordExternalPromptChange(
  current: DiscordChannelPolicy,
  allowExternalPrompt: boolean,
): DiscordChannelPolicy {
  return normalizeChannelPolicy({
    ...current,
    allowExternalPrompt,
    allowedRoleIds: allowExternalPrompt ? current.allowedRoleIds : null,
  });
}

/** Toggles a role restriction (`null` selects Everyone in channel; unchecking the last role resets to `null`). */
export function toggleDiscordAllowedRole(
  current: DiscordChannelPolicy,
  roleId: string | null,
): DiscordChannelPolicy {
  if (roleId === null) {
    return normalizeChannelPolicy({ ...current, allowedRoleIds: null });
  }
  const existing = current.allowedRoleIds ?? [];
  const nextIds = existing.includes(roleId)
    ? existing.filter((id) => id !== roleId)
    : [...existing, roleId];
  return normalizeChannelPolicy({
    ...current,
    allowedRoleIds: nextIds.length > 0 ? nextIds : null,
  });
}

/** Formats Discord role IDs into human-readable `@RoleName` labels using `data.roles`. */
export function formatDiscordRoleNames(
  roleIds: readonly string[],
  roles: readonly DiscordRole[],
  maxVisible = 2,
): string {
  const byId = new Map(roles.map((role) => [role.id, role.name]));
  const names = roleIds.map((id) => `@${byId.get(id) ?? id}`);
  if (names.length <= maxVisible) return names.join(", ");
  return `${names.slice(0, maxVisible).join(", ")} +${names.length - maxVisible}`;
}

/** Computes concrete confirmation bullet messages for any permissive delta between before and after policies. */
export function buildDiscordConfirmBullets(
  before: DiscordChannelPolicy,
  after: DiscordChannelPolicy,
  roles: readonly DiscordRole[],
  t: Translator,
): string[] {
  const prev = normalizeChannelPolicy(before);
  const next = normalizeChannelPolicy(after);
  const bullets: string[] = [];

  if (prev.channelScope === "external" && next.channelScope === "internal") {
    bullets.push(t("discordChannelsConfirmBulletInternal"));
    return bullets;
  }

  if (next.allowExternalPrompt) {
    const previousRoles = prev.allowedRoleIds;
    const broaderRoles = previousRoles !== null &&
      (next.allowedRoleIds === null || next.allowedRoleIds.some((id) => !previousRoles.includes(id)));
    if (!prev.allowExternalPrompt || broaderRoles) {
      bullets.push(
        next.allowedRoleIds
          ? t("discordChannelsConfirmBulletRoles", { roles: formatDiscordRoleNames(next.allowedRoleIds, roles, 4) })
          : t("discordChannelsConfirmBulletExternal"),
      );
    }
  }

  if (prev.threadReplyMode !== "auto" && next.threadReplyMode === "auto") {
    bullets.push(t("discordChannelsConfirmBulletReplies"));
  }
  if (prev.newPostsMode !== "auto" && next.newPostsMode === "auto") {
    bullets.push(t("discordChannelsConfirmBulletPosts"));
  }

  return bullets;
}

export function DiscordChannelsView() {
  const { organizationId, canManageOrg } = useDemo();
  const { t } = useLocale();

  if (!organizationId) {
    return (
      <div className="mx-auto w-full max-w-[896px] space-y-6 pb-24">
        <div className="space-y-3">
          <Link
            href="/channels"
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            <span>{t("discordChannelsBack")}</span>
          </Link>
          <PageHeader
            title={
              <span className="inline-flex items-center gap-2.5">
                <ChannelLogo id="discord" className="size-6 shrink-0" />
                <span>{t("discordChannelsTitle")}</span>
              </span>
            }
          />
        </div>
        <DiscordChannelsSkeleton />
      </div>
    );
  }

  return <DiscordChannelsContent key={organizationId} orgId={organizationId} canManageOrg={canManageOrg} />;
}

function DiscordChannelsContent({ orgId, canManageOrg }: { orgId: string; canManageOrg: boolean }) {
  const { t } = useLocale();

  const [loadState, setLoadState] = React.useState<LoadState>({ status: "loading" });
  const [refreshing, setRefreshing] = React.useState(false);
  const [reloadTick, setReloadTick] = React.useState(0);

  const [draftToggle, setDraftToggle] = React.useState(true);
  const [draftPolicies, setDraftPolicies] = React.useState<Record<string, DiscordChannelPolicy>>({});

  const [tab, setTab] = React.useState<DiscordChannelFilterTab>("external");
  const [query, setQuery] = React.useState("");

  const [editingChannelId, setEditingChannelId] = React.useState<string | null>(null);
  const [modalDraft, setModalDraft] = React.useState<DiscordChannelPolicy | null>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<TranslationKey | null>(null);

  const baseline = loadState.status === "ready" ? loadState.data : null;

  React.useEffect(() => {
    if (!canManageOrg) return;
    let cancelled = false;

    void readDiscordChannels(orgId).then((res) => {
      if (cancelled) return;
      setRefreshing(false);

      if (res.status === 403) {
        setLoadState({ status: "forbidden" });
        return;
      }
      if (res.body.error === "discord_not_connected") {
        setLoadState({ status: "not_connected" });
        return;
      }
      if (res.status === 404 || res.status === 503 || res.body.error === "discord_not_configured") {
        setLoadState({ status: "unavailable" });
        return;
      }
      if (res.status !== 200) {
        setLoadState({ status: "error", errorKey: errorCopyKey(res.body.error ?? { status: res.status }) });
        return;
      }

      const parsed = parseDiscordChannelsResponse(res.body);
      if (!parsed) {
        setLoadState({ status: "error", errorKey: errorCopyKey("invalid_response") });
        return;
      }

      setLoadState({ status: "ready", data: parsed });
      setDraftToggle(parsed.allowExternalChannels);
      setDraftPolicies(buildDraftPolicies(parsed.channels));
      setSaveError(null);
    });

    return () => {
      cancelled = true;
    };
  }, [orgId, canManageOrg, reloadTick]);

  const { changeCount, payload } = React.useMemo(() => {
    if (!baseline) return { changeCount: 0, payload: {} };
    return computePendingPatch(baseline, draftToggle, draftPolicies);
  }, [baseline, draftToggle, draftPolicies]);

  const editingChannel = React.useMemo(
    () => (baseline && editingChannelId ? baseline.channels.find((ch) => ch.id === editingChannelId) ?? null : null),
    [baseline, editingChannelId],
  );

  const editingBeforePolicy = React.useMemo(() => {
    if (!editingChannel) return null;
    return draftPolicies[editingChannel.id] ?? editingChannel.policy;
  }, [editingChannel, draftPolicies]);

  function openEditDialog(channel: DiscordManagedChannel) {
    const current = normalizeChannelPolicy(draftPolicies[channel.id] ?? channel.policy);
    setEditingChannelId(channel.id);
    setModalDraft(current);
    setConfirmOpen(false);
  }

  function closeEditDialog() {
    setEditingChannelId(null);
    setModalDraft(null);
    setConfirmOpen(false);
  }

  function commitModalDraft() {
    if (!editingChannel || !modalDraft) return;
    const normalized = normalizeChannelPolicy(modalDraft);
    setDraftPolicies((prev) => ({ ...prev, [editingChannel.id]: normalized }));
    setSaveError(null);
    closeEditDialog();
  }

  function handleApplyClick() {
    if (!editingChannel || !modalDraft || !editingBeforePolicy) return;
    const normalized = normalizeChannelPolicy(modalDraft);
    if (isPermissiveDelta(editingBeforePolicy, normalized)) {
      setConfirmOpen(true);
      return;
    }
    commitModalDraft();
  }

  function handleDiscard() {
    if (!baseline || saving) return;
    setDraftToggle(baseline.allowExternalChannels);
    setDraftPolicies(buildDraftPolicies(baseline.channels));
    setSaveError(null);
  }

  async function handleSave() {
    if (!baseline || changeCount === 0 || saving) return;
    setSaving(true);
    setSaveError(null);

    const res = await updateDiscordChannels(orgId, payload);
    setSaving(false);

    if (res.status !== 200) {
      setSaveError(errorCopyKey(res.body.error ?? { status: res.status }));
      return;
    }

    const parsedPatch = parseDiscordChannelsPatchResponse(res.body);
    const nextBaseline: DiscordChannelsResponse = parsedPatch
      ? applyPatchResponse(baseline, parsedPatch)
      : {
          ...baseline,
          allowExternalChannels: draftToggle,
          channels: baseline.channels.map((ch) => {
            const draft = draftPolicies[ch.id];
            return draft ? { ...ch, policy: normalizeChannelPolicy(draft) } : ch;
          }),
        };

    setLoadState({ status: "ready", data: nextBaseline });
    setDraftToggle(nextBaseline.allowExternalChannels);
    setDraftPolicies(buildDraftPolicies(nextBaseline.channels));
    toast.success(t("discordChannelsSavedToast"));
  }

  const headerSubtitle = baseline?.guildName
    ? t("discordChannelsSubtitleServer", { server: baseline.guildName })
    : undefined;

  const confirmBullets = editingBeforePolicy && modalDraft && baseline
    ? buildDiscordConfirmBullets(editingBeforePolicy, modalDraft, baseline.roles, t)
    : [];

  return (
    <div className="mx-auto w-full max-w-[896px] space-y-6 pb-24">
      <div className="space-y-3">
        <Link
          href="/channels"
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          <span>{t("discordChannelsBack")}</span>
        </Link>

        <PageHeader
          title={
            <span className="inline-flex items-center gap-2.5">
              <ChannelLogo id="discord" className="size-6 shrink-0" />
              <span>{t("discordChannelsTitle")}</span>
            </span>
          }
          description={headerSubtitle}
          actions={
            baseline ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={refreshing || saving}
                onClick={() => {
                  setRefreshing(true);
                  setReloadTick((value) => value + 1);
                }}
              >
                <RotateCw className={cn("size-3.5", refreshing && "motion-safe:animate-spin")} aria-hidden />
                {t("discordChannelsRefresh")}
              </Button>
            ) : null
          }
        />
      </div>

      {!canManageOrg || loadState.status === "forbidden" ? (
        <AdminOnlyCard />
      ) : loadState.status === "loading" ? (
        <DiscordChannelsSkeleton />
      ) : loadState.status === "not_connected" ? (
        <DiscordNotConnectedCard />
      ) : loadState.status === "unavailable" ? (
        <DiscordUnavailableCard />
      ) : loadState.status === "error" ? (
        <PageLoadError
          message={t(loadState.errorKey)}
          onRetry={() => {
            setLoadState({ status: "loading" });
            setReloadTick((value) => value + 1);
          }}
        />
      ) : (
        <DiscordChannelsWorkspace
          data={loadState.data}
          draftToggle={draftToggle}
          draftPolicies={draftPolicies}
          tab={tab}
          query={query}
          saving={saving}
          onToggleMaster={(checked) => {
            setDraftToggle(checked);
            setSaveError(null);
          }}
          onTabChange={setTab}
          onQueryChange={setQuery}
          onEditChannel={openEditDialog}
        />
      )}

      {/* Sticky Bottom Save Bar */}
      {changeCount > 0 ? (
        <div
          role="region"
          aria-live="polite"
          className="fixed inset-x-4 bottom-5 z-40 mx-auto max-w-[640px] rounded-xl border border-border bg-card px-4 py-3 shadow-overlay"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="flex items-center gap-2 text-sm font-medium text-foreground tabular-nums">
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning-dot" />
                <span>
                  {changeCount === 1
                    ? t("discordChannelsUnsavedOne")
                    : t("discordChannelsUnsavedMany", { count: changeCount })}
                </span>
              </p>
              {saveError ? (
                <p role="alert" className="text-[13px] text-destructive">
                  {t(saveError)}
                </p>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center justify-end gap-2">
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={handleDiscard}>
                {t("discordChannelsDiscard")}
              </Button>
              <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
                {saving ? <Loader2 className="motion-safe:animate-spin" aria-hidden /> : null}
                {saving ? t("discordChannelsSaving") : t("discordChannelsSaveChanges")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Edit Channel Policy Dialog */}
      <Dialog
        open={Boolean(editingChannel && modalDraft)}
        onOpenChange={(open) => {
          if (!open && !confirmOpen) closeEditDialog();
        }}
      >
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-[540px]">
          {editingChannel && modalDraft && baseline ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-1.5 pr-8">
                  {modalDraft.channelScope === "internal" ? (
                    <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  ) : (
                    <Hash className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  )}
                  <span className="truncate">{editingChannel.name}</span>
                </DialogTitle>
                <DialogDescription>{t("discordChannelsEditSubtitle")}</DialogDescription>
              </DialogHeader>

              <DiscordChannelEditForm
                channel={editingChannel}
                draft={modalDraft}
                roles={baseline.roles}
                onChange={setModalDraft}
              />

              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeEditDialog}>
                  {t("cancel")}
                </Button>
                <Button type="button" onClick={handleApplyClick}>
                  {t("discordChannelsApply")}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Red Confirmation AlertDialog for permissive deltas */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="sm:max-w-[440px]">
          {editingChannel && modalDraft ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="text-destructive">
                  {t("discordChannelsConfirmTitle", { channel: editingChannel.name })}
                </AlertDialogTitle>
                <AlertDialogDescription>{t("discordChannelsConfirmDesc")}</AlertDialogDescription>
              </AlertDialogHeader>

              <ul className="space-y-1.5 rounded-lg border border-border bg-muted/60 px-3.5 py-3 text-[13px] text-foreground">
                {confirmBullets.map((bullet) => (
                  <li key={bullet} className="flex items-start gap-2">
                    <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-destructive" />
                    <span>{bullet}</span>
                  </li>
                ))}
              </ul>

              <AlertDialogFooter>
                <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                <AlertDialogAction className={DESTRUCTIVE_ACTION} onClick={commitModalDraft}>
                  {t("discordChannelsApply")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Main workspace body: server-level master switch, tab/search toolbar, responsive channel table, and guardrail note. */
export function DiscordChannelsWorkspace({
  data,
  draftToggle,
  draftPolicies,
  tab,
  query,
  saving,
  onToggleMaster,
  onTabChange,
  onQueryChange,
  onEditChannel,
}: {
  data: DiscordChannelsResponse;
  draftToggle: boolean;
  draftPolicies: Record<string, DiscordChannelPolicy>;
  tab: DiscordChannelFilterTab;
  query: string;
  saving: boolean;
  onToggleMaster: (checked: boolean) => void;
  onTabChange: (tab: DiscordChannelFilterTab) => void;
  onQueryChange: (query: string) => void;
  onEditChannel: (channel: DiscordManagedChannel) => void;
}) {
  const { t } = useLocale();

  const channelsWithDraft = React.useMemo(
    () =>
      data.channels.map((channel) => ({
        ...channel,
        policy: normalizeChannelPolicy(draftPolicies[channel.id] ?? channel.policy),
      })),
    [data.channels, draftPolicies],
  );

  const baselineById = React.useMemo(
    () => new Map(data.channels.map((channel) => [channel.id, channel])),
    [data.channels],
  );

  const externalCount = channelsWithDraft.filter((ch) => ch.policy.channelScope === "external").length;
  const allCount = channelsWithDraft.length;
  const filteredChannels = filterDiscordChannels(channelsWithDraft, query, tab);

  return (
    <>
      {/* Server-level master switch */}
      <section className="rounded-xl border border-border bg-card p-4 sm:px-5">
        <div className="flex items-start justify-between gap-4 sm:items-center">
          <div className="min-w-0 space-y-1">
            <h2 className="text-[15px] font-medium text-foreground">{t("discordChannelsMasterTitle")}</h2>
            <p className="text-[13px] text-muted-foreground">{t("discordChannelsMasterDesc")}</p>
          </div>
          <Switch
            checked={draftToggle}
            onCheckedChange={onToggleMaster}
            disabled={saving}
            aria-label={t("discordChannelsMasterTitle")}
            className="mt-0.5 sm:mt-0"
          />
        </div>
        {!draftToggle ? (
          <p
            role="status"
            className="mt-3 flex items-center gap-2 border-t border-divider-subtle pt-3 text-[13px] font-medium text-warning"
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning-dot" />
            <span>{t("discordChannelsPausedNote")}</span>
          </p>
        ) : null}
      </section>

      {/* Channel Table Card */}
      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <Tabs value={tab} onValueChange={(next) => onTabChange(next as DiscordChannelFilterTab)}>
            <TabsList>
              <TabsTrigger value="external" className="tabular-nums">
                {t("discordChannelsTabExternal", { count: externalCount })}
              </TabsTrigger>
              <TabsTrigger value="all" className="tabular-nums">
                {t("discordChannelsTabAll", { count: allCount })}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <SearchInput
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={t("discordChannelsFilterPlaceholder")}
            wrapperClassName="sm:w-56"
            className="h-9"
          />
        </div>

        {allCount === 0 && !query.trim() ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-foreground">{t("discordChannelsNoChannelsTitle")}</p>
            <p className="mx-auto mt-1 max-w-md text-[13px] text-muted-foreground">
              {t("discordChannelsNoChannelsDesc")}
            </p>
          </div>
        ) : tab === "external" && externalCount === 0 && !query.trim() ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-foreground">{t("discordChannelsNoExternalTitle")}</p>
            <p className="mx-auto mt-1 max-w-md text-[13px] text-muted-foreground">
              {t("discordChannelsNoExternalDesc")}
            </p>
          </div>
        ) : filteredChannels.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-muted-foreground">
            {t("discordChannelsNoMatches")}
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow className="bg-background/60 hover:bg-background/60">
                    <TableHead className="px-4 text-[13px] font-medium text-muted-foreground">
                      {t("discordChannelsColChannel")}
                    </TableHead>
                    <TableHead className="px-4 text-[13px] font-medium text-muted-foreground">
                      {t("discordChannelsColWho")}
                    </TableHead>
                    <TableHead className="px-4 text-[13px] font-medium text-muted-foreground">
                      {t("discordChannelsColReplies")}
                    </TableHead>
                    <TableHead className="px-4 text-[13px] font-medium text-muted-foreground">
                      {t("discordChannelsColNewPosts")}
                    </TableHead>
                    <TableHead className="px-4 text-right text-[13px] font-medium text-muted-foreground">
                      <span className="sr-only">{t("discordChannelsColAction")}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredChannels.map((channel) => {
                    const baselineChannel = baselineById.get(channel.id) ?? channel;
                    const effectivePolicy = channel.policy;
                    const isExternal = effectivePolicy.channelScope === "external";
                    const dirty = !policiesEqual(baselineChannel.policy, effectivePolicy);
                    const paused = isExternal && !draftToggle;

                    return (
                      <TableRow
                        key={channel.id}
                        className={cn(
                          "border-divider-subtle hover:bg-row-hover",
                          dirty && "bg-primary/[0.03] hover:bg-primary/[0.05]",
                        )}
                      >
                        <TableCell className="px-4 py-3.5 whitespace-normal">
                          <div className="flex items-center gap-1.5">
                            {isExternal ? (
                              <Hash className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                            ) : (
                              <Lock className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                            )}
                            <span className="font-medium text-foreground">{channel.name}</span>
                            {dirty ? (
                              <span
                                title={t("discordChannelsUnsavedIndicator")}
                                aria-label={t("discordChannelsUnsavedIndicator")}
                                className="size-1.5 shrink-0 rounded-full bg-primary"
                              />
                            ) : null}
                          </div>
                          <p className="mt-0.5 text-[13px] text-muted-foreground">
                            {isExternal
                              ? t("discordChannelsScopeExternalLabel")
                              : t("discordChannelsScopeInternalLabel")}
                            {paused ? ` · ${t("discordChannelsPausedShort")}` : ""}
                          </p>
                        </TableCell>

                        <TableCell className={cn("px-4 py-3.5", paused && "opacity-55")}>
                          <DiscordWhoCell policy={effectivePolicy} roles={data.roles} t={t} />
                        </TableCell>

                        <TableCell className={cn("px-4 py-3.5", paused && "opacity-55")}>
                          <DiscordPostModeCell isExternal={isExternal} mode={effectivePolicy.threadReplyMode} t={t} />
                        </TableCell>

                        <TableCell className={cn("px-4 py-3.5", paused && "opacity-55")}>
                          <DiscordPostModeCell isExternal={isExternal} mode={effectivePolicy.newPostsMode} t={t} />
                        </TableCell>

                        <TableCell className="px-4 py-3.5 text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={saving}
                            onClick={() => onEditChannel(baselineChannel)}
                          >
                            {t("discordChannelsEdit")}
                          </Button>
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
                const baselineChannel = baselineById.get(channel.id) ?? channel;
                const effectivePolicy = channel.policy;
                const isExternal = effectivePolicy.channelScope === "external";
                const dirty = !policiesEqual(baselineChannel.policy, effectivePolicy);
                const paused = isExternal && !draftToggle;

                return (
                  <li
                    key={channel.id}
                    className={cn("space-y-3 px-4 py-3.5", dirty && "bg-primary/[0.03]")}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          {isExternal ? (
                            <Hash className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                          ) : (
                            <Lock className="size-3.5 shrink-0 text-subtle-foreground" aria-hidden />
                          )}
                          <span className="truncate font-medium text-foreground">{channel.name}</span>
                          {dirty ? (
                            <span
                              title={t("discordChannelsUnsavedIndicator")}
                              aria-label={t("discordChannelsUnsavedIndicator")}
                              className="size-1.5 shrink-0 rounded-full bg-primary"
                            />
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-[13px] text-muted-foreground">
                          {isExternal
                            ? t("discordChannelsScopeExternalLabel")
                            : t("discordChannelsScopeInternalLabel")}
                          {paused ? ` · ${t("discordChannelsPausedShort")}` : ""}
                        </p>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={saving}
                        onClick={() => onEditChannel(baselineChannel)}
                      >
                        {t("discordChannelsEdit")}
                      </Button>
                    </div>

                    <dl className={cn("grid grid-cols-1 gap-2 text-[13px]", paused && "opacity-55")}>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-muted-foreground">{t("discordChannelsColWho")}</dt>
                        <dd className="text-right">
                          <DiscordWhoCell policy={effectivePolicy} roles={data.roles} t={t} align="right" />
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-muted-foreground">{t("discordChannelsColReplies")}</dt>
                        <dd className="text-right">
                          <DiscordPostModeCell isExternal={isExternal} mode={effectivePolicy.threadReplyMode} t={t} />
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3">
                        <dt className="text-muted-foreground">{t("discordChannelsColNewPosts")}</dt>
                        <dd className="text-right">
                          <DiscordPostModeCell isExternal={isExternal} mode={effectivePolicy.newPostsMode} t={t} />
                        </dd>
                      </div>
                    </dl>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      {/* Always-enforced guardrails footer */}
      <div className="flex items-start gap-2.5 rounded-xl border border-border bg-card px-4 py-3 text-[13px] text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p>{t("discordChannelsGuardrailNote")}</p>
      </div>
    </>
  );
}

/** Form body inside the Edit Channel Policy dialog. */
export function DiscordChannelEditForm({
  channel,
  draft,
  roles,
  onChange,
}: {
  channel: DiscordManagedChannel;
  draft: DiscordChannelPolicy;
  roles: readonly DiscordRole[];
  onChange: (next: DiscordChannelPolicy) => void;
}) {
  const { t } = useLocale();
  const isExternal = draft.channelScope === "external";
  const showInternalWarning = !isExternal && channel.detectedScope === "external";

  return (
    <div className="space-y-4">
      {/* RadioGroup 1: Channel scope */}
      <div className="space-y-2">
        <p className="text-[13px] font-medium text-foreground">{t("discordChannelsFieldScope")}</p>
        <PolicyRadioPair
          label={t("discordChannelsFieldScope")}
          value={draft.channelScope}
          onValueChange={(next) => onChange(applyDiscordScopeChange(draft, next as DiscordChannelScope))}
          options={[
            {
              value: "external",
              title: t("discordChannelsScopeExternal"),
              description: t("discordChannelsScopeExternalDesc"),
            },
            {
              value: "internal",
              title: t("discordChannelsScopeInternal"),
              description: t("discordChannelsScopeInternalDesc"),
              warn: channel.detectedScope === "external",
            },
          ]}
        />
      </div>

      {showInternalWarning ? (
        <div
          role="note"
          className="flex items-start gap-2.5 rounded-lg border border-warning-dot/40 bg-warning-bg px-3.5 py-2.5 text-[13px] leading-snug text-warning"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>{t("discordChannelsWarningInternal")}</p>
        </div>
      ) : null}

      {isExternal ? (
        <>
          {/* RadioGroup 2: Who can prompt Waka */}
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">{t("discordChannelsColWho")}</p>
            <PolicyRadioPair
              label={t("discordChannelsColWho")}
              value={draft.allowExternalPrompt ? "external" : "members"}
              onValueChange={(next) => onChange(applyDiscordExternalPromptChange(draft, next === "external"))}
              options={[
                {
                  value: "members",
                  title: t("discordChannelsMembersOnly"),
                  description: t("discordChannelsMembersOnlyDesc"),
                },
                {
                  value: "external",
                  title: t("discordChannelsAnyoneInChannel"),
                  description: t("discordChannelsAnyoneInChannelDesc"),
                  warn: true,
                },
              ]}
            />

            {/* Role selector when external prompts are allowed and server roles exist */}
            {draft.allowExternalPrompt && roles.length > 0 ? (
              <div className="space-y-2 rounded-lg border border-border bg-background/60 p-3">
                <div className="space-y-0.5">
                  <p className="text-[13px] font-medium text-foreground">{t("discordChannelsRoleFilterLabel")}</p>
                  <p className="text-[13px] text-muted-foreground">{t("discordChannelsRoleFilterHint")}</p>
                </div>

                <div className="divide-y divide-divider-subtle rounded-md border border-border bg-card">
                  <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm text-foreground transition-colors duration-150 hover:bg-row-hover">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 rounded border-input accent-primary"
                      checked={draft.allowedRoleIds === null}
                      onChange={() => onChange(toggleDiscordAllowedRole(draft, null))}
                    />
                    <span className="font-medium">{t("discordChannelsRoleEveryone")}</span>
                  </label>
                  <div className="max-h-36 divide-y divide-divider-subtle overflow-y-auto">
                    {roles.map((role) => {
                      const selected = draft.allowedRoleIds?.includes(role.id) ?? false;
                      return (
                        <label
                          key={role.id}
                          className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm text-foreground transition-colors duration-150 hover:bg-row-hover"
                        >
                          <input
                            type="checkbox"
                            className="size-4 shrink-0 rounded border-input accent-primary"
                            checked={selected}
                            onChange={() => onChange(toggleDiscordAllowedRole(draft, role.id))}
                          />
                          <span className="truncate">@{role.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* RadioGroup 3: Thread replies */}
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">{t("discordChannelsColReplies")}</p>
            <PolicyRadioPair
              label={t("discordChannelsColReplies")}
              value={draft.threadReplyMode}
              onValueChange={(next) => {
                if (draft.allowExternalPrompt && next === "preview") return;
                onChange(normalizeChannelPolicy({ ...draft, threadReplyMode: next as DiscordPostMode }));
              }}
              options={[
                {
                  value: "preview",
                  title: t("discordChannelsPreviewFirst"),
                  description: t("discordChannelsPreviewFirstRepliesDesc"),
                  disabled: draft.allowExternalPrompt,
                },
                {
                  value: "auto",
                  title: t("discordChannelsAutoSend"),
                  description: t("discordChannelsAutoSendRepliesDesc"),
                  warn: true,
                },
              ]}
            />
            {draft.allowExternalPrompt ? (
              <p className="text-[13px] leading-snug text-warning">{t("discordChannelsAutoLockNote")}</p>
            ) : null}
          </div>

          {/* RadioGroup 4: New posts */}
          <div className="space-y-2">
            <p className="text-[13px] font-medium text-foreground">{t("discordChannelsColNewPosts")}</p>
            <PolicyRadioPair
              label={t("discordChannelsColNewPosts")}
              value={draft.newPostsMode}
              onValueChange={(next) =>
                onChange(normalizeChannelPolicy({ ...draft, newPostsMode: next as DiscordPostMode }))
              }
              options={[
                {
                  value: "preview",
                  title: t("discordChannelsPreviewFirst"),
                  description: t("discordChannelsPreviewFirstPostsDesc"),
                },
                {
                  value: "auto",
                  title: t("discordChannelsAutoSend"),
                  description: t("discordChannelsAutoSendPostsDesc"),
                  warn: true,
                },
              ]}
            />
            {draft.newPostsMode === "preview" ? (
              <p className="text-[13px] leading-snug text-muted-foreground">
                {t("discordChannelsPreviewPostsNote")}
              </p>
            ) : null}
          </div>

          {/* Amber Warning Callout */}
          {draft.allowExternalPrompt ||
          draft.threadReplyMode === "auto" ||
          draft.newPostsMode === "auto" ? (
            <div
              role="note"
              className="flex items-start gap-2.5 rounded-lg border border-warning-dot/40 bg-warning-bg px-3.5 py-2.5 text-[13px] leading-snug text-warning"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                {draft.allowExternalPrompt
                  ? t("discordChannelsWarningExternal")
                  : t("discordChannelsWarningAutoSend")}
              </p>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function DiscordWhoCell({
  policy,
  roles,
  t,
  align = "left",
}: {
  policy: DiscordChannelPolicy;
  roles: readonly DiscordRole[];
  t: Translator;
  align?: "left" | "right";
}) {
  if (policy.channelScope !== "external" || !policy.allowExternalPrompt) {
    return <span className="text-sm text-muted-foreground">{t("discordChannelsMembersOnly")}</span>;
  }

  const label = policy.allowedRoleIds
    ? policy.allowedRoleIds.length === 1
      ? t("discordChannelsRoleSingle", { role: formatDiscordRoleNames(policy.allowedRoleIds, roles, 1) })
      : t("discordChannelsRoleMultiple", { roles: formatDiscordRoleNames(policy.allowedRoleIds, roles, 2) })
    : t("discordChannelsAnyoneInChannel");

  return (
    <div className={cn("flex flex-col gap-0.5", align === "right" ? "items-end" : "items-start")}>
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-warning">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning-dot" />
        <span>{label}</span>
      </span>
    </div>
  );
}

function DiscordPostModeCell({
  isExternal,
  mode,
  t,
}: {
  isExternal: boolean;
  mode: DiscordPostMode;
  t: Translator;
}) {
  if (!isExternal) {
    return <span className="text-sm text-muted-foreground">{t("discordChannelsAutoSend")}</span>;
  }
  if (mode === "auto") {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-warning">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning-dot" />
        <span>{t("discordChannelsAutoSend")}</span>
      </span>
    );
  }
  return <span className="text-sm text-muted-foreground">{t("discordChannelsPreviewFirst")}</span>;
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
  onValueChange,
}: {
  label: string;
  value: string;
  options: [PolicyRadioOption, PolicyRadioOption];
  onValueChange: (value: string) => void;
}) {
  return (
    <RadioGroup
      aria-label={label}
      value={value}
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
            "flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-lg border border-input bg-card px-3 py-2.5 text-left transition-colors duration-150 ease-out outline-none",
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
          <span className="text-[13px] leading-snug text-muted-foreground">{option.description}</span>
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}

function AdminOnlyCard() {
  const { t } = useLocale();
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-6">
      <div className="flex items-start gap-3">
        <Lock className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="space-y-1">
          <h2 className="text-[15px] font-medium text-foreground">{t("discordChannelsAdminOnlyTitle")}</h2>
          <p className="text-[13px] text-muted-foreground">{t("discordChannelsAdminOnlyDesc")}</p>
        </div>
      </div>
      <div>
        <Link href="/channels" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
          {t("discordChannelsBackToApps")}
        </Link>
      </div>
    </section>
  );
}

function DiscordNotConnectedCard() {
  const { t } = useLocale();
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-6">
      <div className="flex items-start gap-3.5">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-card">
          <ChannelLogo id="discord" className="size-6" />
        </span>
        <div className="space-y-1">
          <h2 className="text-[15px] font-medium text-foreground">{t("discordChannelsUnlinkedTitle")}</h2>
          <p className="text-[13px] text-muted-foreground">{t("discordChannelsNotConnectedDesc")}</p>
        </div>
      </div>
      <div>
        <Link href="/channels" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
          {t("discordChannelsBackToApps")}
        </Link>
      </div>
    </section>
  );
}

function DiscordUnavailableCard() {
  const { t } = useLocale();
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-6">
      <div className="flex items-start gap-3.5">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-card">
          <ChannelLogo id="discord" className="size-6" />
        </span>
        <div className="space-y-1">
          <h2 className="text-[15px] font-medium text-foreground">{t("discordChannelsUnavailableTitle")}</h2>
          <p className="text-[13px] text-muted-foreground">{t("discordChannelsUnavailableDesc")}</p>
        </div>
      </div>
      <div>
        <Link href="/channels" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
          {t("discordChannelsBackToApps")}
        </Link>
      </div>
    </section>
  );
}

function DiscordChannelsSkeleton() {
  return (
    <div aria-hidden className="space-y-6">
      <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 sm:px-5">
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-3.5 w-80 max-w-full" />
        </div>
        <Skeleton className="h-5 w-8 rounded-full" />
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <Skeleton className="h-9 w-48 rounded-lg" />
          <Skeleton className="h-9 w-56 rounded-md" />
        </div>
        <div className="divide-y divide-divider-subtle">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="flex items-center justify-between gap-4 px-4 py-4">
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3 w-24" />
              </div>
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-14 rounded-sm" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
