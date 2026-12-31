"use client";

import { accessFailureReason } from "@/lib/analytics/access-reason";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { isSlackPlaceholderEmail, isTeamPlaceholderEmail, isTeamsPlaceholderEmail } from "@/lib/auth/placeholder-email";
import type { Locale } from "@/lib/locale";

import { useState } from "react";
import { Link2, Loader2, Mail, Send, UserMinus, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { asRole, inviteLink, InvitePeopleButton, roleKey, ROLES, type Role, useCopyInviteLink } from "@/components/invite-people";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import { ChannelLogo } from "@/components/brand-icons";
import { PersonAvatar } from "@/components/person-avatar";
import { TeamMemberSettings } from "@/components/team-member-settings";
import { DataTable, RowActionsMenu, type DataTableColumn } from "@/components/data-table";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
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
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth/client";
import { useLocale } from "@/lib/i18n";
import type { MemberChatAppsRow } from "@/lib/member-chat-apps";
import type { InvitationRow, MemberRow } from "@/lib/members-data";
import { membersResource, useOrgResource } from "@/lib/org-data";
import { visibleEmail } from "@/lib/utils";

type AuthError = { code?: string; message?: string; status?: number } | null | undefined;
type MembersTab = "members" | "invites" | "settings";
type RoleFilter = "all" | Role;

/** Override the DataTable defaults with a 42px header, 13px header text and 16px horizontal row padding. */
const HEAD = "h-[42px] text-[13px]";
const CELL = "py-3";

/**
 * The Members page reads and writes via Better Auth's organization API. Only admins can invite, change roles or
 * remove members. The server prevents the last admin from leaving, being removed or being demoted.
 * Show actions by role. Members can leave from /account. Use toasts for action results and inline errors for reads
 * and form fields.
 */
export function MembersView({ emailInvites, emailSetupPending }: { emailInvites: boolean; emailSetupPending: boolean }) {
  const { locale, t } = useLocale();
  const workbench = useWorkbenchOrg();
  const { data: session } = authClient.useSession();
  const organizationId = workbench.orgId;
  const isAdmin = workbench.role === "admin";
  const myUserId = session?.user.id ?? null;

  const loaded = useOrgResource(organizationId ? membersResource(organizationId, isAdmin) : null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<MemberRow | null>(null);
  const [tab, setTab] = useState<MembersTab>("members");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [query, setQuery] = useState("");
  const [now] = useState(() => Date.now());

  const copyLink = useCopyInviteLink(organizationId);
  const reload = () => void loaded.reload();

  async function run(
    key: string,
    action: () => Promise<{ error?: AuthError }>,
    messages: { error: string; success?: string },
  ): Promise<boolean> {
    if (busy) return false;
    setBusy(key);
    const result = await action().catch((error: unknown) => ({ error: { message: error instanceof Error ? error.message : undefined } }));
    setBusy(null);
    if (result.error) {
      toast.error(messages.error, { description: t(errorCopyKey(result.error)) });
      return false;
    }
    if (messages.success) toast.success(messages.success);
    reload();
    return true;
  }

  /** Resending extends an active invitation's expiry and sends another email. Replace an expired invitation before revoking the old one. */
  async function onResend(invitation: InvitationRow) {
    if (!organizationId) return;
    const expired = new Date(invitation.expiresAt).getTime() <= now;
    await run(
      `resend:${invitation.id}`,
      async () => {
        const resent = await authClient.organization.inviteMember({
          email: invitation.email,
          role: asRole(invitation.role),
          organizationId,
          resend: true,
        });
        if (resent.error) trackProductEvent("waka_invite_failed", { org_id: organizationId, method: "resend", reason: accessFailureReason(resent.error), count: 1 });
        const newId = (resent.data as { id?: string } | null)?.id;
        if (!resent.error && expired && newId && newId !== invitation.id) {
          await authClient.organization.cancelInvitation({ invitationId: invitation.id }).catch(() => undefined);
        }
        return resent;
      },
      { error: t("membersErrorResend"), success: t("membersInviteResent", { email: invitation.email }) },
    );
  }

  async function onConfirmRemove() {
    if (!organizationId || !confirmRemove) return;
    const member = confirmRemove;
    const ok = await run(
      `remove:${member.id}`,
      () => authClient.organization.removeMember({ memberIdOrEmail: member.id, organizationId }),
      { error: t("membersErrorRemove"), success: t("membersRemoved", { name: member.user.name }) },
    );
    if (ok) setConfirmRemove(null);
  }

  if (!organizationId) return null;

  const members = loaded.error ? null : (loaded.data?.members ?? null);
  const invitations = loaded.error ? null : (loaded.data?.invitations ?? null);
  const chatApps = loaded.error ? null : (loaded.data?.chatApps ?? null);
  const needle = query.trim().toLowerCase();
  const visibleMembers = (members ?? []).filter((member) => {
    if (roleFilter !== "all" && asRole(member.role) !== roleFilter) return false;
    if (!needle) return true;
    return member.user.name.toLowerCase().includes(needle) || visibleEmail(member.user.email).toLowerCase().includes(needle);
  });
  const visibleInvitations = (invitations ?? []).filter((invitation) => !needle || invitation.email.toLowerCase().includes(needle));
  const inviterName = (inviterId: string | null | undefined) => {
    const inviter = members?.find((member) => member.userId === inviterId);
    return inviter ? inviter.user.name || visibleEmail(inviter.user.email) : "—";
  };
  const shownTab = tab === "invites" && !isAdmin ? "members" : tab;
  const showInvites = shownTab === "invites";

  const renderIdentity = (member: MemberRow) => (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <PersonAvatar id={member.userId} label={member.user.name || visibleEmail(member.user.email)} className="size-[34px] text-sm" />
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          <span className="truncate">{member.user.name}</span>
          {member.userId === myUserId ? (
            <Badge variant="secondary" className="h-auto px-[7px] py-px">
              {t("membersYou")}
            </Badge>
          ) : null}
        </p>
        <p className="truncate text-[13px] text-muted-foreground">{isSlackPlaceholderEmail(member.user.email) ? "Slack" : isTeamsPlaceholderEmail(member.user.email) ? "Teams" : visibleEmail(member.user.email)}</p>
      </div>
    </div>
  );

  const renderRole = (member: MemberRow) => {
    const role = asRole(member.role);
    if (!isAdmin || member.userId === myUserId || isTeamPlaceholderEmail(member.user.email)) {
      return <span className="text-[13px] font-medium text-foreground">{t(roleKey(member.role))}</span>;
    }
    return (
      <Select
        value={role}
        disabled={busy !== null}
        onValueChange={(next) => {
          if (next !== "admin" && next !== "member") return;
          if (next === role) return;
          void run(
            `role:${member.id}`,
            () => authClient.organization.updateMemberRole({ memberId: member.id, role: next, organizationId: organizationId ?? "" }),
            {
              error: t("membersErrorRole"),
              success: t("membersRoleChanged", { name: member.user.name, role: t(roleKey(next)) }),
            },
          );
        }}
      >
        <SelectTrigger size="sm" className="w-28 text-[13px] font-medium" aria-label={t("membersRoleLabel")}>
          {busy === `role:${member.id}` ? <Loader2 className="animate-spin text-muted-foreground" /> : null}
          <SelectValue>{(value) => t(roleKey(value as string))}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start">
          {ROLES.map((item) => (
            <SelectItem key={item} value={item}>
              {t(roleKey(item))}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  };

  const renderActions = (member: MemberRow) => {
    if (member.userId === myUserId) return <span className="inline-block size-8" aria-hidden />;
    return (
      <RowActionsMenu label={t("rowActions")} disabled={busy !== null}>
        <DropdownMenuItem variant="destructive" onClick={() => setConfirmRemove(member)}>
          <UserMinus />
          {t("membersRemove")}
        </DropdownMenuItem>
      </RowActionsMenu>
    );
  };

  const columns: DataTableColumn<MemberRow>[] = [
    {
      id: "name",
      header: t("membersColMember"),
      sortValue: (member) => member.user.name || visibleEmail(member.user.email),
      headClassName: `${HEAD} pl-4`,
      // Takes the room the other columns leave, so a long email is cut instead of pushing the actions out of view.
      cellClassName: `${CELL} w-full max-w-0 pl-4`,
      cell: renderIdentity,
    },
    {
      id: "role",
      header: t("membersRoleLabel"),
      sortValue: (member) => (asRole(member.role) === "admin" ? 0 : 1),
      headClassName: `${HEAD} w-[150px]`,
      cellClassName: CELL,
      cell: renderRole,
    },
    {
      id: "chatApps",
      header: t("membersColChatApps"),
      sortValue: (member) => {
        const row = chatApps?.get(member.userId);
        return -(Number(row?.whatsapp ?? false) + Number(row?.telegram ?? false) + Number(row?.imessage ?? false));
      },
      headClassName: `${HEAD} w-[130px]`,
      cellClassName: CELL,
      cell: (member) => <ChatAppsCell row={chatApps?.get(member.userId) ?? null} known={chatApps !== null} />,
    },
    {
      id: "joined",
      header: t("membersColJoined"),
      sortValue: (member) => new Date(member.createdAt).getTime() || null,
      firstDirection: "desc",
      headClassName: `${HEAD} w-[140px] max-xl:hidden`,
      cellClassName: `${CELL} max-xl:hidden`,
      cell: (member) => <span className="text-[13px] text-foreground/80 tabular-nums">{formatDate(member.createdAt, locale)}</span>,
    },
    ...(isAdmin
      ? [
          {
            id: "actions",
            header: <span className="sr-only">{t("membersColActions")}</span>,
            headClassName: `${HEAD} w-14`,
            cellClassName: `${CELL} pr-3 text-right`,
            cell: renderActions,
          } satisfies DataTableColumn<MemberRow>,
        ]
      : []),
  ];

  const removeBusy = confirmRemove ? busy === `remove:${confirmRemove.id}` : false;

  const roleSelect = (
    <Select value={roleFilter} onValueChange={(next) => setRoleFilter((next as RoleFilter | null) ?? "all")}>
      <SelectTrigger className="h-[38px] w-full sm:w-36" aria-label={t("membersFilterRoleLabel")}>
        <SelectValue>{(value) => (value === "all" ? t("membersFilterAll") : t(roleKey(value as string)))}</SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align="end">
        {(["all", "admin", "member"] as RoleFilter[]).map((value) => (
          <SelectItem key={value} value={value}>
            {value === "all" ? t("membersFilterAll") : t(roleKey(value))}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const membersTable = (
    <DataTable
      label={t("membersTitle")}
      rows={visibleMembers}
      columns={columns}
      getRowId={(member) => member.id}
      rowClassName={() => "hover:bg-row-hover"}
      defaultSort={{ id: "joined", direction: "asc" }}
      resetKey={`${roleFilter}|${query}`}
      loading={members === null}
      renderMobileRow={(member) => (
        <div className="flex items-center gap-3">
          {renderIdentity(member)}
          <div className="flex shrink-0 items-center gap-1">
            {renderRole(member)}
            {isAdmin ? renderActions(member) : null}
          </div>
        </div>
      )}
      empty={
        <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-4 py-8 text-center">
          <p className="text-sm text-muted-foreground">{t("membersSearchEmpty")}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setRoleFilter("all");
              setQuery("");
            }}
          >
            {t("membersClearFilters")}
          </Button>
        </div>
      }
    />
  );

  const invitesPanel = (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      {invitations === null ? (
        <div aria-busy="true" className="divide-y divide-border">
          {[0, 1].map((index) => (
            <div key={index} aria-hidden className="flex h-[62px] items-center gap-3 px-4">
              <Skeleton className="size-[34px] rounded-full" />
              <Skeleton className="h-3.5 w-48" />
            </div>
          ))}
        </div>
      ) : visibleInvitations.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">
          {invitations.length === 0 ? t("membersInvitesEmpty") : t("membersSearchEmpty")}
        </p>
      ) : (
        <>
          <div
            aria-hidden
            className="hidden h-[42px] grid-cols-[minmax(0,1fr)_90px_120px_130px_240px] items-center gap-3 border-b border-border bg-muted/30 pr-3 pl-4 text-[13px] font-medium text-muted-foreground xl:grid"
          >
            <span>{t("membersInviteEmail")}</span>
            <span>{t("membersRoleLabel")}</span>
            <span>{t("membersColInvitedBy")}</span>
            <span>{t("membersColStatus")}</span>
            <span />
          </div>
          <ul aria-label={t("membersTabInvites")} className="divide-y divide-border">
            {visibleInvitations.map((invitation) => {
              const expired = new Date(invitation.expiresAt).getTime() <= now;
              return (
                <li
                  key={invitation.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 hover:bg-row-hover xl:grid xl:min-h-[62px] xl:grid-cols-[minmax(0,1fr)_90px_120px_130px_240px] xl:pr-3"
                >
                  <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
                    <span className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Mail className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 truncate text-sm font-medium text-foreground">{invitation.email}</span>
                  </div>
                  <span className="text-[13px] font-medium text-foreground">{t(roleKey(invitation.role))}</span>
                  <span className="truncate text-[13px] text-foreground/80">{inviterName(invitation.inviterId)}</span>
                  <span className="text-[13px]">
                    {expired ? (
                      <Badge variant="warning">{t("membersInviteExpired")}</Badge>
                    ) : (
                      <span className="text-muted-foreground">
                        {t("membersInviteExpires", { date: formatDate(invitation.expiresAt, locale) })}
                      </span>
                    )}
                  </span>
                  <div className="ml-auto flex items-center justify-end gap-1.5">
                    {emailInvites ? <Button
                      variant="outline"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void onResend(invitation)}
                    >
                      {busy === `resend:${invitation.id}` ? <Loader2 className="animate-spin" /> : <Send />}
                      {t("membersResendInvite")}
                    </Button> : null}
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="outline"
                            size="icon-sm"
                            aria-label={t("membersCopyLink")}
                            onClick={() => void copyLink(inviteLink(window.location.origin, invitation.id), "email")}
                          />
                        }
                      >
                        <Link2 />
                      </TooltipTrigger>
                      <TooltipContent>{t("membersCopyLink")}</TooltipContent>
                    </Tooltip>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:bg-destructive/5 hover:text-destructive"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          `cancel:${invitation.id}`,
                          () => authClient.organization.cancelInvitation({ invitationId: invitation.id }),
                          {
                            error: t("membersErrorCancel"),
                            success: t("membersInviteCancelled", { email: invitation.email }),
                          },
                        )
                      }
                    >
                      {busy === `cancel:${invitation.id}` ? <Loader2 className="animate-spin" /> : <X />}
                      {t("membersCancelInvite")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );

  const tabCount = (count: number | undefined) =>
    count === undefined ? null : (
      <span className="rounded-full bg-black/[0.06] px-[7px] py-px text-xs font-medium text-foreground/80 tabular-nums dark:bg-white/10">
        {count}
      </span>
    );

  return (
    <div className="mx-auto w-full max-w-[896px] space-y-6">
      <PageHeader
        title={t("membersTitle")}
        actions={
          isAdmin ? (
            <InvitePeopleButton key={organizationId} organizationId={organizationId} emailInvites={emailInvites} onInvited={reload} size="lg">
              <UserPlus />
              {t("membersInviteBtn")}
            </InvitePeopleButton>
          ) : null
        }
      />

      {isAdmin && emailSetupPending ? (
        <p role="status" className="rounded-xl border border-border bg-muted px-4 py-3 text-sm">
          {t("membersEmailNotReady")}
        </p>
      ) : null}

      {loaded.error ? (
        <PageLoadError message={t("membersLoadError")} onRetry={reload} />
      ) : (
        <Tabs value={shownTab} onValueChange={(next) => setTab(next as MembersTab)} className="gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <TabsList className="h-10 self-start">
              <TabsTrigger value="members" className="px-3">
                {t("membersTitle")}
                {tabCount(members?.length)}
              </TabsTrigger>
              {isAdmin ? (
                <TabsTrigger value="invites" className="px-3">
                  {t("membersTabInvites")}
                  {tabCount(invitations?.length)}
                </TabsTrigger>
              ) : null}
              <TabsTrigger value="settings" className="px-3">{t("membersTabSettings")}</TabsTrigger>
            </TabsList>
            {shownTab === "settings" ? null : <div className="flex max-w-full flex-col gap-3 sm:ml-auto sm:flex-row sm:items-center">
              {showInvites ? null : roleSelect}
              <SearchInput
                wrapperClassName="sm:w-[280px]"
                placeholder={t("membersSearchPlaceholder")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>}
          </div>
          <TabsContent value="members">{membersTable}</TabsContent>
          {isAdmin ? <TabsContent value="invites">{invitesPanel}</TabsContent> : null}
          <TabsContent value="settings"><TeamMemberSettings key={organizationId} orgId={organizationId} /></TabsContent>
        </Tabs>
      )}

      <AlertDialog
        open={confirmRemove !== null}
        onOpenChange={(open) => {
          if (!open && !removeBusy) setConfirmRemove(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmRemove ? t("membersRemoveConfirmTitle", { name: confirmRemove.user.name }) : ""}</AlertDialogTitle>
            <AlertDialogDescription>{t("membersRemoveConfirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeBusy}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground [background-image:none] hover:bg-destructive/90"
              disabled={removeBusy}
              onClick={() => void onConfirmRemove()}
            >
              {removeBusy ? <Loader2 className="animate-spin" /> : null}
              {t("membersRemove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The chat apps the member linked (WhatsApp, Telegram, iMessage) as their logos, or "—" for none (or when the list could not be read). */
function ChatAppsCell({ row, known }: { row: MemberChatAppsRow | null; known: boolean }) {
  const { t } = useLocale();
  const linked = known && row ? ([
    row.whatsapp ? (["whatsapp", t("membersChatAppWhatsapp")] as const) : null,
    row.telegram ? (["telegram", t("membersChatAppTelegram")] as const) : null,
    row.imessage ? (["imessage", t("membersChatAppImessage")] as const) : null,
  ].filter((app) => app !== null)) : [];
  if (linked.length === 0) return <span className="text-[13px] text-subtle-foreground">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      {linked.map(([id, label]) => (
        <Tooltip key={id}>
          <TooltipTrigger render={<span className="inline-flex size-6 items-center justify-center" />}>
            <ChannelLogo id={id} className="size-[18px]" />
            <span className="sr-only">{label}</span>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

function formatDate(value: string | Date, locale: Locale): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : locale === "pt-BR" ? "pt-BR" : locale === "de" ? "de-DE" : "en", { year: "numeric", month: "short", day: "numeric" }).format(date);
}
