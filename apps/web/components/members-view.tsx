"use client";

import { accessFailureReason } from "@/lib/analytics/access-reason";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { isSlackPlaceholderEmail, isTeamPlaceholderEmail, isTeamsPlaceholderEmail } from "@/lib/auth/placeholder-email";
import { dayText } from "@/lib/dates";

import { useState } from "react";
import { Link2, Loader2, Mail, Send, Undo2, UserMinus, UserPlus, X } from "lucide-react";
import { errorCopyKey } from "@/lib/error-copy";

import { EmptyState } from "@/components/empty-state";
import { asRole, ConfirmDialog, InvitePeopleButton, inviteLink, roleKey, ROLES, useCopyInviteLink, type Role } from "@/components/invite-people";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import { ChannelLogo } from "@/components/brand-icons";
import { PersonAvatar } from "@/components/person-avatar";
import { TeamMemberSettings } from "@/components/team-member-settings";
import { DataTable, RowActionsMenu, type DataTableColumn } from "@/components/data-table";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { confirmMemberDepartment } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { DEPARTMENT_NAME, isDepartment } from "@/lib/departments";
import { useLocale } from "@/lib/i18n";
import type { MemberChatAppsRow } from "@/lib/member-chat-apps";
import type { InvitationRow, MemberRow } from "@/lib/members-data";
import { membersResource, useOrgResource } from "@/lib/org-data";
import { cn, visibleEmail } from "@/lib/utils";

type AuthError = { code?: string; message?: string; status?: number } | null | undefined;
type MembersTab = "members" | "invites" | "settings";
type RoleFilter = "all" | Role;
/** What is asked before it is done. */
type Confirm = { kind: "remove" | "admin" | "department"; member: MemberRow } | { kind: "revoke"; invitation: InvitationRow };

/** Override the DataTable defaults with a 42px header, 13px header text and 16px horizontal row padding. */
const HEAD = "h-[42px] text-2sm";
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
  /** The question that was asked last, which stays while its dialog closes, and why the answer to it did not work. */
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  /** What the last small action did, written in the row it was about. */
  const [note, setNote] = useState<{ id: string; text: string; failed?: boolean } | null>(null);
  const { copyLink } = useCopyInviteLink(organizationId);
  const [tab, setTab] = useState<MembersTab>("members");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [query, setQuery] = useState("");
  const [now] = useState(() => Date.now());

  const reload = () => void loaded.reload();

  async function run(key: string, action: () => Promise<{ error?: AuthError }>): Promise<string | null> {
    setBusy(key);
    const result = await action().catch((error: unknown) => ({ error: { message: error instanceof Error ? error.message : undefined } }));
    setBusy(null);
    if (result.error) return t(errorCopyKey(result.error));
    reload();
    return null;
  }

  async function changeRole(member: MemberRow, role: Role) {
    if (!organizationId || busy) return null;
    setNote(null);
    return run(`role:${member.id}`, () => authClient.organization.updateMemberRole({ memberId: member.id, role, organizationId }));
  }

  /** A member may change their department meanwhile. The list is read again either way, so the admin sees the one they have now. */
  async function saveDepartment(member: MemberRow, confirmed: boolean) {
    if (!organizationId || busy || !member.department) return null;
    const { department } = member;
    setNote(null);
    const failure = await run(`department:${member.id}`, async () => {
      const { status, body } = await confirmMemberDepartment(organizationId, member.id, department, confirmed);
      return status === 200 ? {} : { error: { status, code: typeof body.error === "string" ? body.error : undefined } };
    });
    if (failure) reload();
    return failure;
  }

  /** Resending extends an active invitation's expiry and sends another email. Replace an expired invitation before revoking the old one. */
  async function onResend(invitation: InvitationRow) {
    if (!organizationId || busy) return;
    setNote(null);
    const expired = new Date(invitation.expiresAt).getTime() <= now;
    const failure = await run(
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
    );
    setNote(failure ? { id: invitation.id, text: `${t("membersErrorResend")}. ${failure}`, failed: true } : { id: invitation.id, text: t("membersInviteResent") });
  }

  function ask(question: Confirm) {
    setNote(null);
    setConfirmError(null);
    setConfirm(question);
    setConfirmOpen(true);
  }

  async function onConfirm() {
    if (!organizationId || !confirm || busy) return;
    setConfirmError(null);
    const failure = confirm.kind === "remove"
      ? await run("confirm", () => authClient.organization.removeMember({ memberIdOrEmail: confirm.member.id, organizationId }))
      : confirm.kind === "revoke"
        ? await run("confirm", () => authClient.organization.cancelInvitation({ invitationId: confirm.invitation.id }))
        : confirm.kind === "department"
          ? await saveDepartment(confirm.member, true)
          : await changeRole(confirm.member, "admin");
    if (failure) return setConfirmError(failure);
    setConfirmOpen(false);
  }

  if (!organizationId) return null;

  const nameOf = (member: MemberRow) => member.user.name || visibleEmail(member.user.email);
  const departmentName = ({ department }: MemberRow) => (isDepartment(department) ? t(DEPARTMENT_NAME[department]) : "—");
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
        <p className="truncate text-2sm text-muted-foreground">{isSlackPlaceholderEmail(member.user.email) ? "Slack" : isTeamsPlaceholderEmail(member.user.email) ? "Teams" : visibleEmail(member.user.email)}</p>
      </div>
    </div>
  );

  const renderRole = (member: MemberRow) => {
    const role = asRole(member.role);
    if (!isAdmin || member.userId === myUserId || isTeamPlaceholderEmail(member.user.email)) {
      return <span className="text-2sm font-medium text-foreground">{t(roleKey(member.role))}</span>;
    }
    return (<>
      <Select
        value={role}
        disabled={busy !== null}
        onValueChange={(next) => {
          if (next !== "admin" && next !== "member") return;
          if (next === role) return;
          // An admin sees the bills and can delete the team, so making one is asked first. Going back is not.
          if (next === "admin") return ask({ kind: "admin", member });
          void changeRole(member, next).then((failure) => failure && setNote({ id: member.id, text: `${t("membersErrorRole")}. ${failure}`, failed: true }));
        }}
      >
        <SelectTrigger size="sm" className="w-28 text-2sm font-medium" aria-label={t("membersRoleLabel")}>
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
      {note?.id === member.id ? <p role="alert" className="mt-1 max-w-56 text-2sm text-destructive">{note.text}</p> : null}
    </>);
  };

  const renderDepartment = (member: MemberRow) => (<>
    <span className="flex items-center gap-2">
      <span className={cn("text-2sm", member.departmentWaiting || !member.department ? "text-muted-foreground" : "text-foreground")}>{departmentName(member)}</span>
      {member.departmentWaiting ? (
        <Button variant="outline" size="xs" disabled={busy !== null} onClick={() => ask({ kind: "department", member })}
          aria-label={t("membersDepartmentConfirmTitle", { name: nameOf(member), department: departmentName(member) })}>
          {t("membersDepartmentConfirm")}
        </Button>
      ) : null}
    </span>
    {note?.id === `department:${member.id}` ? <p role="alert" className="mt-1 max-w-56 text-2sm text-destructive">{note.text}</p> : null}
  </>);

  const renderActions = (member: MemberRow) => {
    if (member.userId === myUserId) return <span className="inline-block size-8" aria-hidden />;
    const confirmed = isDepartment(member.department) && member.department !== "other" && !member.departmentWaiting;
    return (
      <RowActionsMenu label={t("rowActions")} disabled={busy !== null}>
        {confirmed ? (
          <DropdownMenuItem onClick={() => void saveDepartment(member, false).then((failure) => failure && setNote({ id: `department:${member.id}`, text: `${t("membersErrorDepartment")}. ${failure}`, failed: true }))}>
            <Undo2 />
            {t("membersDepartmentWithdraw")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem variant="destructive" onClick={() => ask({ kind: "remove", member })}>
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
    ...(isAdmin
      ? [
          {
            id: "department",
            header: t("accountDepartment"),
            // The ones waiting for an admin come first.
            sortValue: (member) => (member.department ? `${member.departmentWaiting ? 0 : 1}${departmentName(member)}` : null),
            headClassName: `${HEAD} w-[180px]`,
            cellClassName: CELL,
            cell: renderDepartment,
          } satisfies DataTableColumn<MemberRow>,
        ]
      : []),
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
      cell: (member) => <span className="text-2sm text-foreground/80 tabular-nums">{dayText(member.createdAt, locale)}</span>,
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

  const roleSelect = (
    <Select value={roleFilter} onValueChange={(next) => setRoleFilter((next as RoleFilter | null) ?? "all")}>
      <SelectTrigger className="w-full sm:w-36" aria-label={t("membersFilterRoleLabel")}>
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

  const clearFilters = (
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
        <>
          <div className="flex items-center gap-3">
            {renderIdentity(member)}
            <div className="flex shrink-0 items-center gap-1">
              {renderRole(member)}
              {isAdmin ? renderActions(member) : null}
            </div>
          </div>
          {member.department ? <div className="mt-2 pl-[46px]">{renderDepartment(member)}</div> : null}
        </>
      )}
      empty={
        <EmptyState title={t("membersSearchEmpty")} action={clearFilters} />
      }
    />
  );

  const INVITE_COLUMNS = "xl:grid-cols-[minmax(0,1fr)_100px_160px_200px_32px]";
  const invitesPanel = invitations && visibleInvitations.length === 0 ? (
    invitations.length ? <EmptyState title={t("membersSearchEmpty")} action={clearFilters} />
      : <EmptyState title={t("membersInvitesEmpty")} description={t("membersInvitesEmptyHint")} />
  ) : (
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
      ) : (
        <>
          <div
            aria-hidden
            className={cn("hidden h-[42px] items-center gap-3 border-b border-border bg-muted/30 pr-3 pl-4 text-2sm font-medium text-muted-foreground xl:grid", INVITE_COLUMNS)}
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
                  className={cn("relative flex flex-wrap items-center gap-x-3 gap-y-1 py-3 pr-14 pl-4 hover:bg-row-hover xl:grid xl:min-h-[62px] xl:gap-y-0 xl:pr-3", INVITE_COLUMNS)}
                >
                  <div className="flex w-full min-w-0 items-center gap-3">
                    <span className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Mail className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 truncate text-sm font-medium text-foreground" title={invitation.email}>{invitation.email}</span>
                  </div>
                  <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-[46px] xl:contents">
                    <span className="text-2sm font-medium text-foreground">{t(roleKey(invitation.role))}</span>
                    <span className="truncate text-2sm text-foreground/80">{inviterName(invitation.inviterId)}</span>
                    <span className="flex min-w-0 items-center gap-1.5 text-2sm text-muted-foreground">
                      {busy === `resend:${invitation.id}` ? <Loader2 role="img" aria-label={t("membersInviteResending")} className="size-3.5 animate-spin" /> : null}
                      {expired ? <Badge variant="warning">{t("membersInviteExpired")}</Badge>
                        : <span className="truncate">{t("membersInviteExpires", { date: dayText(invitation.expiresAt, locale) })}</span>}
                    </span>
                  </div>
                  <div className="max-xl:absolute max-xl:top-3 max-xl:right-3">
                    <RowActionsMenu label={t("membersInviteActions", { email: invitation.email })} disabled={busy !== null}>
                      {emailInvites ? <DropdownMenuItem onClick={() => void onResend(invitation)}><Send />{t("membersResendInvite")}</DropdownMenuItem> : null}
                      <DropdownMenuItem onClick={() => void copyLink(inviteLink(window.location.origin, invitation.id), "email", invitation.id)
                        .then((ok) => ok && setNote({ id: invitation.id, text: t("membersLinkCopied") }))}>
                        <Link2 />{t("membersCopyLink")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={() => ask({ kind: "revoke", invitation })}><X />{t("membersCancelInvite")}</DropdownMenuItem>
                    </RowActionsMenu>
                  </div>
                  <p role={note?.id === invitation.id && note.failed ? "alert" : "status"}
                    className={cn("w-full pl-[46px] text-2sm empty:hidden xl:col-span-full", note?.failed ? "text-destructive" : "text-muted-foreground")}>
                    {note?.id === invitation.id ? note.text : null}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );

  const question = !confirm ? null
    : confirm.kind === "remove" ? { title: t("membersRemoveConfirmTitle", { name: nameOf(confirm.member) }), body: t("membersRemoveConfirmBody"), action: t("membersRemove") }
    : confirm.kind === "revoke" ? { title: t("membersRevokeTitle", { email: confirm.invitation.email }), body: t("membersRevokeBody"), action: t("membersCancelInvite") }
    : confirm.kind === "department" ? { title: t("membersDepartmentConfirmTitle", { name: nameOf(confirm.member), department: departmentName(confirm.member) }), body: t("membersDepartmentConfirmBody"), action: t("membersDepartmentConfirm"), safe: true }
    : { title: t("membersAdminTitle", { name: nameOf(confirm.member) }), body: t("membersAdminMeans"), action: t("membersAdminBtn"), safe: true };

  const tabCount = (count: number | undefined) =>
    count === undefined ? null : (
      <span className="text-muted-foreground tabular-nums">{count}</span>
    );

  return (
    <div className="w-full space-y-6">
      <PageHeader
        title={t("membersTitle")}
        actions={
          isAdmin ? (
            <InvitePeopleButton key={organizationId} organizationId={organizationId} emailInvites={emailInvites} onInvited={reload}>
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
        <PageLoadError error={loaded.error} onRetry={reload} />
      ) : (
        <Tabs value={shownTab} onValueChange={(next) => { setNote(null); setTab(next as MembersTab); }} className="gap-4">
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
          {shownTab === "settings" || (showInvites && !invitations?.length) ? null : (
            <div className="flex max-w-full flex-col gap-3 sm:flex-row sm:items-center">
              <SearchInput
                wrapperClassName="sm:w-[280px]"
                placeholder={t("membersSearchPlaceholder")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {showInvites ? null : roleSelect}
            </div>
          )}
          <TabsContent value="members">{membersTable}</TabsContent>
          {isAdmin ? <TabsContent value="invites">{invitesPanel}</TabsContent> : null}
          <TabsContent value="settings"><TeamMemberSettings key={organizationId} orgId={organizationId} /></TabsContent>
        </Tabs>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title={question?.title}
        body={question?.body}
        action={question?.action}
        safe={question?.safe}
        busy={busy !== null}
        error={confirmError}
        onConfirm={() => void onConfirm()}
        onClose={() => setConfirmOpen(false)}
      />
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
  if (linked.length === 0) return <span className="text-2sm text-subtle-foreground">—</span>;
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
