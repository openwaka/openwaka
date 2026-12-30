"use client";

import { accessFailureReason } from "@/lib/analytics/access-reason";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { isSlackPlaceholderEmail, isTeamPlaceholderEmail, isTeamsPlaceholderEmail } from "@/lib/auth/placeholder-email";
import { dayText } from "@/lib/dates";

import { useState } from "react";
import { Check, Copy, Link2, Loader2, Mail, RefreshCw, Send, UserMinus, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { EmptyState } from "@/components/empty-state";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import { ChannelLogo } from "@/components/brand-icons";
import { PersonAvatar } from "@/components/person-avatar";
import { TeamMemberSettings } from "@/components/team-member-settings";
import { DataTable, RowActionsMenu, type DataTableColumn } from "@/components/data-table";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { batchInviteOrgMembers, disableInviteLink, fetchInviteLink, resetInviteLink } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { INVITE_BATCH_MAX, parseInviteEmails } from "@/lib/invite-emails";
import type { MemberChatAppsRow } from "@/lib/member-chat-apps";
import type { InvitationRow, MemberRow } from "@/lib/members-data";
import { membersResource, useOrgResource } from "@/lib/org-data";
import { useCopy } from "@/lib/use-copy";
import { cn, visibleEmail } from "@/lib/utils";

type Role = "admin" | "member";
type AuthError = { code?: string; message?: string; status?: number } | null | undefined;
type MembersTab = "members" | "invites" | "settings";
type InviteTab = "email" | "link";
/** Per-address result for a batch of email invitations. */
type InviteResult = { email: string; link: string | null; error: TranslationKey | null };

const ROLES: Role[] = ["member", "admin"];
type RoleFilter = "all" | Role;
/** What is asked before it is done. */
type Confirm = { kind: "remove" | "admin"; member: MemberRow } | { kind: "revoke"; invitation: InvitationRow } | { kind: "reset" | "off" };

/** Override the DataTable defaults with a 42px header, 13px header text and 16px horizontal row padding. */
const HEAD = "h-[42px] text-2sm";
const CELL = "py-3";

function asRole(role: string | null): Role {
  return role === "admin" ? "admin" : "member";
}

function roleKey(role: string | null): TranslationKey {
  return asRole(role) === "admin" ? "orgsRoleAdmin" : "orgsRoleMember";
}

/** The invitation ID identifies the link. Invitees open it with the email address on the invitation. */
function inviteLink(origin: string, invitationId: string): string {
  return `${origin}/invite/${encodeURIComponent(invitationId)}`;
}

/** Anyone signed in can use this reusable team invite link to join as a member. */
function joinLink(origin: string, token: string): string {
  return `${origin}/join/${encodeURIComponent(token)}`;
}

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
  const { copied, copy } = useCopy();
  const [tab, setTab] = useState<MembersTab>("members");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [query, setQuery] = useState("");
  const [now] = useState(() => Date.now());

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteTab, setInviteTab] = useState<InviteTab>("email");
  const [emailsText, setEmailsText] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<Role>("member");
  const [results, setResults] = useState<InviteResult[] | null>(null);
  /** Reusable invite token. Undefined means it has not loaded yet. Null means there is no link. */
  const [joinToken, setJoinToken] = useState<string | null | undefined>(undefined);
  /**
   * Why the last read of the link failed. A failed read is not "no link": the tab then offers a retry instead of
   * Create, which would replace a link people may already have.
   */
  const [joinTokenError, setJoinTokenError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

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

  /** `keep` has the addresses that were not invited, so that nobody types them again. */
  function openInvite(keep: readonly string[] = []) {
    setEmailsText(keep.join("\n"));
    setEmailError(null);
    if (!keep.length) setInviteRole("member");
    setResults(null);
    setInviteTab("email");
    setInviteOpen(true);
  }

  const parsedInvite = parseInviteEmails(emailsText);
  const parsedInviteCount = parsedInvite.emails.length;
  const overBatchLimit = parsedInviteCount > INVITE_BATCH_MAX;
  const liveEmailError = overBatchLimit ? t("membersInviteTooMany", { max: INVITE_BATCH_MAX }) : emailError;

  /**
   * Submit up to INVITE_BATCH_MAX email addresses in a single backend batch request so each batch consumes
   * one HTTP request while still enforcing permission, member-cap and per-team 24-hour email limits.
   * Show success or failure separately for each address.
   */
  async function onInvite(event: React.FormEvent) {
    event.preventDefault();
    if (!organizationId || busy) return;
    const { emails, invalid } = parsedInvite;
    if (emails.length > INVITE_BATCH_MAX) {
      setEmailError(t("membersInviteTooMany", { max: INVITE_BATCH_MAX }));
      return;
    }
    if (invalid.length > 0) {
      setEmailError(t("membersInviteEmailInvalid", { emails: invalid.slice(0, 3).join(", ") }));
      return;
    }
    if (emails.length === 0) {
      setEmailError(t("membersInviteEmailRequired"));
      return;
    }
    setBusy("invite");
    const response = await batchInviteOrgMembers(organizationId, { emails, role: inviteRole });
    setBusy(null);
    if (response.status === 400 && response.body.error === "invite_batch_limit") {
      setEmailError(t("membersInviteTooMany", { max: INVITE_BATCH_MAX }));
      return;
    }
    let done: InviteResult[];
    if (response.status === 200 && Array.isArray(response.body.results)) {
      done = response.body.results.map((row) => ({
        email: row.email,
        link: row.id ? inviteLink(window.location.origin, row.id) : null,
        error: row.error ? errorCopyKey(row.error) : null,
      }));
    } else {
      const code =
        typeof response.body.code === "string"
          ? response.body.code
          : typeof response.body.error === "string"
            ? response.body.error
            : undefined;
      const fallbackError = errorCopyKey({ code, status: response.status || undefined });
      done = emails.map((target) => ({ email: target, link: null, error: fallbackError }));
    }
    const failures = done.filter((row) => row.error);
    if (failures.length < done.length) {
      setResults(done);
      reload();
      return;
    }
    // Nobody was invited: stay in the form, with the addresses in it and the reason under them.
    const reasons = new Set(failures.map((row) => row.error!));
    setEmailError([t("membersErrorInvite"), ...(reasons.size === 1 ? [t([...reasons][0]!)] : failures.map((row) => `${row.email}: ${t(row.error!)}`))].join("\n"));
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

  async function loadJoinToken() {
    if (!organizationId) return;
    setJoinTokenError(null);
    const result = await fetchInviteLink(organizationId).catch(() => null);
    const token = result?.status === 200 ? result.body?.token : undefined;
    if (typeof token === "string" || token === null) setJoinToken(token);
    else setJoinTokenError(result ? String(result.body?.error ?? `HTTP ${result.status}`) : "NETWORK_ERROR");
  }

  /** Creates the link, makes a new one in its place, or turns it off. */
  async function changeLink(off = false): Promise<string | null> {
    if (!organizationId || busy) return null;
    setBusy("link");
    setLinkError(null);
    const result = await (off ? disableInviteLink(organizationId) : resetInviteLink(organizationId)).catch(() => null);
    setBusy(null);
    const token = off ? null : result?.body?.token;
    if (result?.status !== 200 || (!off && typeof token !== "string")) {
      return `${t("membersErrorLink")}. ${t(errorCopyKey(result ? String(result.body?.error ?? `HTTP ${result.status}`) : "NETWORK_ERROR"))}`;
    }
    setJoinToken(typeof token === "string" ? token : null);
    return null;
  }

  /** Copies and says so on the button or row called `id`. A link that cannot be copied is shown, to copy by hand. */
  async function copyLink(link: string, kind: "link" | "email", id: string) {
    const ok = await copy(link, id);
    if (ok) trackProductEvent("waka_invite_link_copied", { org_id: organizationId, link_kind: kind });
    else toast.error(t("membersCopyFailed"), { description: link });
    return ok;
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
        : confirm.kind === "admin" ? await changeRole(confirm.member, "admin") : await changeLink(confirm.kind === "off");
    if (failure) return setConfirmError(failure);
    if (confirm.kind === "remove") setJoinToken(undefined);
    setConfirmOpen(false);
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

  const renderActions = (member: MemberRow) => {
    if (member.userId === myUserId) return <span className="inline-block size-8" aria-hidden />;
    return (
      <RowActionsMenu label={t("rowActions")} disabled={busy !== null}>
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
        <div className="flex items-center gap-3">
          {renderIdentity(member)}
          <div className="flex shrink-0 items-center gap-1">
            {renderRole(member)}
            {isAdmin ? renderActions(member) : null}
          </div>
        </div>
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

  const failed = (results ?? []).filter((row) => row.error);
  const nameOf = (member: MemberRow) => member.user.name || visibleEmail(member.user.email);
  const question = !confirm ? null
    : confirm.kind === "remove" ? { title: t("membersRemoveConfirmTitle", { name: nameOf(confirm.member) }), body: t("membersRemoveConfirmBody"), action: t("membersRemove") }
    : confirm.kind === "revoke" ? { title: t("membersRevokeTitle", { email: confirm.invitation.email }), body: t("membersRevokeBody"), action: t("membersCancelInvite") }
    : confirm.kind === "admin" ? { title: t("membersAdminTitle", { name: nameOf(confirm.member) }), body: t("membersAdminMeans"), action: t("membersAdminBtn"), safe: true }
    : confirm.kind === "reset" ? { title: t("membersLinkResetTitle"), body: t("membersLinkResetBody"), action: t("membersLinkResetBtn") }
    : { title: t("membersLinkOffTitle"), body: t("membersLinkOffBody"), action: t("membersLinkDisableBtn") };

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
            <Button onClick={() => openInvite()}>
              <UserPlus />
              {t("membersInviteBtn")}
            </Button>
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

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="sm:max-w-[520px]">
          {results ? (
            <>
              <DialogHeader>
                <DialogTitle>{failed.length ? t("membersInvitePartial", { sent: results.length - failed.length, total: results.length }) : t("membersInviteSentCount", { count: results.length })}</DialogTitle>
                <DialogDescription>{t(emailInvites ? "membersInviteResultDesc" : "membersInviteShareLink")}</DialogDescription>
              </DialogHeader>
              <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border" aria-label={t("membersInviteResultTitle")}>
                {results.map((row) => (
                  <li key={row.email} className="flex min-h-12 items-center gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground">{row.email}</span>
                      {row.error ? <span className="block text-2sm text-destructive">{t(row.error)}</span> : null}
                    </span>
                    {row.link ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => void copyLink(row.link ?? "", "email", row.email)}>
                        {copied === row.email ? <Check /> : <Copy />}
                        {t(copied === row.email ? "membersCopied" : "membersCopyLink")}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => openInvite(failed.map((row) => row.email))}>
                  {t(failed.length ? "membersInviteRetry" : "membersInviteAnother")}
                </Button>
                <Button type="button" autoFocus onClick={() => setInviteOpen(false)}>
                  {t("membersInviteDone")}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <Tabs
              value={inviteTab}
              onValueChange={(next) => {
                const value = next === "link" ? "link" : "email";
                setInviteTab(value);
                if (value === "link" && joinToken === undefined) void loadJoinToken();
              }}
              className="gap-5"
            >
              <DialogHeader>
                <DialogTitle>{t("membersInviteTitle")}</DialogTitle>
              </DialogHeader>
              <TabsList className="h-10 self-start">
                <TabsTrigger value="email" className="px-3">
                  {t("membersInviteTabEmail")}
                </TabsTrigger>
                <TabsTrigger value="link" className="px-3">
                  {t("membersInviteTabLink")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="email">
                <form className="grid gap-5" noValidate onSubmit={(event) => void onInvite(event)}>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="invite-email" className="text-sm font-medium text-foreground">
                        {t("membersInviteEmails")}
                      </label>
                      <span
                        id="invite-email-count"
                        aria-live="polite"
                        className={cn(
                          "text-xs tabular-nums",
                          overBatchLimit ? "font-medium text-destructive" : "text-muted-foreground",
                        )}
                      >
                        {parsedInviteCount} / {INVITE_BATCH_MAX}
                      </span>
                    </div>
                    <Textarea
                      id="invite-email"
                      autoComplete="off"
                      autoFocus
                      rows={3}
                      className="max-h-48"
                      placeholder={t("membersInviteEmailsPlaceholder")}
                      value={emailsText}
                      aria-invalid={liveEmailError ? true : undefined}
                      aria-describedby={liveEmailError ? "invite-email-count invite-email-error" : "invite-email-count invite-email-hint"}
                      onChange={(event) => {
                        setEmailsText(event.target.value);
                        if (emailError) setEmailError(null);
                      }}
                    />
                    {liveEmailError ? (
                      <p id="invite-email-error" role="alert" className="text-2sm whitespace-pre-line text-destructive">
                        {liveEmailError}
                      </p>
                    ) : (
                      <p id="invite-email-hint" className="text-2sm text-muted-foreground">
                        {t(emailInvites ? "membersInviteDesc" : "membersInviteLinkHint")}
                      </p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <span id="invite-role-label" className="block text-sm font-medium text-foreground">
                      {t("membersRoleLabel")}
                    </span>
                    <Select value={inviteRole} onValueChange={(next) => setInviteRole(asRole(next as string))}>
                      <SelectTrigger className="w-40" aria-labelledby="invite-role-label">
                        <SelectValue>{(value) => t(roleKey(value as string))}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {ROLES.map((item) => (
                          <SelectItem key={item} value={item}>
                            {t(roleKey(item))}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {inviteRole === "admin" ? <p className="text-2sm text-muted-foreground">{t("membersAdminMeans")}</p> : null}
                  </div>
                  <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => setInviteOpen(false)}>
                      {t("cancel")}
                    </Button>
                    <Button type="submit" disabled={busy === "invite" || overBatchLimit}>
                      {busy === "invite" ? <Loader2 className="animate-spin" /> : null}
                      {t(emailInvites ? "membersInviteSubmit" : "membersInviteCreate")}
                    </Button>
                  </DialogFooter>
                </form>
              </TabsContent>
              <TabsContent value="link" className="grid gap-4">
                <p className="text-sm text-muted-foreground">{t("membersLinkDesc")}</p>
                {joinTokenError ? (
                  <PageLoadError message={t("membersLinkLoadError", { reason: t(errorCopyKey(joinTokenError)) })} onRetry={() => void loadJoinToken()} />
                ) : joinToken === undefined ? (
                  <Skeleton className="h-9 w-full" />
                ) : joinToken ? (
                  <>
                    <div className="flex min-w-0 items-center gap-2">
                      <Input
                        readOnly
                        value={joinLink(window.location.origin, joinToken)}
                        aria-label={t("membersInviteTabLink")}
                        className="min-w-0 flex-1 bg-muted/50 text-2sm"
                        onFocus={(event) => event.currentTarget.select()}
                      />
                      <Button type="button" variant="outline" onClick={() => void copyLink(joinLink(window.location.origin, joinToken), "link", "join")}>
                        {copied === "join" ? <Check /> : <Copy />}
                        {t(copied === "join" ? "membersCopied" : "membersCopyLink")}
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => ask({ kind: "reset" })}>
                        <RefreshCw />
                        {t("membersLinkResetBtn")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:bg-destructive/5 hover:text-destructive"
                        disabled={busy !== null}
                        onClick={() => ask({ kind: "off" })}
                      >
                        <X />
                        {t("membersLinkDisableBtn")}
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button type="button" className="self-start" disabled={busy !== null} onClick={() => void changeLink().then(setLinkError)}>
                    {busy === "link" ? <Loader2 className="animate-spin" /> : <Link2 />}
                    {t("membersLinkCreateBtn")}
                  </Button>
                )}
                {linkError ? <p role="alert" className="text-2sm text-destructive">{linkError}</p> : null}
              </TabsContent>
            </Tabs>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmOpen} onOpenChange={(open) => (open || busy ? undefined : setConfirmOpen(false))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">{question?.title}</AlertDialogTitle>
            <AlertDialogDescription>{question?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          {confirmError ? <p role="alert" className="text-sm text-destructive">{confirmError}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>{t("cancel")}</AlertDialogCancel>
            <Button variant={question?.safe ? "default" : "destructive"} disabled={busy !== null} focusableWhenDisabled onClick={() => void onConfirm()}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {question?.action}
            </Button>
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
