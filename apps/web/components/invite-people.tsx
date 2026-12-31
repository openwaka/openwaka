"use client";

import { useState } from "react";
import { Copy, Link2, Loader2, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";

import { PageLoadError } from "@/components/page-header";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { batchInviteOrgMembers, disableInviteLink, fetchInviteLink, resetInviteLink } from "@/lib/api/real-client";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { INVITE_BATCH_MAX, parseInviteEmails } from "@/lib/invite-emails";
import { cn } from "@/lib/utils";

export type Role = "admin" | "member";
type InviteTab = "email" | "link";
/** Per-address result for a batch of email invitations. */
type InviteResult = { email: string; link: string | null; error: TranslationKey | null };

export const ROLES: Role[] = ["member", "admin"];

export function asRole(role: string | null): Role {
  return role === "admin" ? "admin" : "member";
}

export function roleKey(role: string | null): TranslationKey {
  return asRole(role) === "admin" ? "orgsRoleAdmin" : "orgsRoleMember";
}

/** The invitation ID identifies the link. Invitees open it with the email address on the invitation. */
export function inviteLink(origin: string, invitationId: string): string {
  return `${origin}/invite/${encodeURIComponent(invitationId)}`;
}

/** Anyone signed in can use this reusable team invite link to join as a member. */
function joinLink(origin: string, token: string): string {
  return `${origin}/join/${encodeURIComponent(token)}`;
}

export function useCopyInviteLink(organizationId: string | null) {
  const { t } = useLocale();
  return async function copyLink(link: string, kind: "link" | "email") {
    try {
      await navigator.clipboard.writeText(link);
      trackProductEvent("waka_invite_link_copied", { org_id: organizationId, link_kind: kind });
      toast.success(t("membersLinkCopied"));
    } catch {
      toast.error(t("membersCopyFailed"), { description: link });
    }
  };
}

type InvitePeopleProps = Pick<React.ComponentProps<typeof Button>, "size" | "variant" | "children"> & {
  organizationId: string;
  emailInvites: boolean;
  onOpen?: () => void;
  onInvited?: () => void;
};

/** Reuse the invitation flow without loading the Members page or its roster. */
export function InvitePeopleButton({ organizationId, emailInvites, onOpen, onInvited, ...button }: InvitePeopleProps) {
  const { t } = useLocale();
  const copyLink = useCopyInviteLink(organizationId);
  const [busy, setBusy] = useState<"link" | "invite" | null>(null);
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
  const [confirmReset, setConfirmReset] = useState(false);

  function openInvite() {
    setEmailsText("");
    setEmailError(null);
    setInviteRole("member");
    setResults(null);
    setInviteTab("email");
    // Removing a teammate can revoke the link while the dialog is closed.
    setJoinToken(undefined);
    setJoinTokenError(null);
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
    if (busy) return;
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
    const sentCount = done.filter((row) => !row.error).length;
    if (sentCount === done.length) toast.success(t("membersInviteSentCount", { count: sentCount }));
    else if (sentCount === 0) toast.error(t("membersErrorInvite"));
    else toast.warning(t("membersInvitePartial", { sent: sentCount, total: done.length }));
    setResults(done);
    if (sentCount > 0) onInvited?.();
  }

  async function loadJoinToken() {
    setJoinTokenError(null);
    const result = await fetchInviteLink(organizationId).catch(() => null);
    const token = result?.status === 200 ? result.body?.token : undefined;
    if (typeof token === "string" || token === null) setJoinToken(token);
    else setJoinTokenError(result ? String(result.body?.error ?? `HTTP ${result.status}`) : "NETWORK_ERROR");
  }

  async function onResetLink() {
    if (busy) return;
    setBusy("link");
    const result = await resetInviteLink(organizationId).catch(() => null);
    setBusy(null);
    setConfirmReset(false);
    if (result?.status !== 200 || typeof result.body?.token !== "string") {
      toast.error(t("membersErrorLink"), { description: t(errorCopyKey(result ? String(result.body?.error ?? `HTTP ${result.status}`) : "NETWORK_ERROR")) });
      return;
    }
    const created = joinToken === null;
    setJoinToken(result.body.token);
    toast.success(created ? t("membersLinkCreated") : t("membersLinkReset"));
  }

  async function onDisableLink() {
    if (busy) return;
    setBusy("link");
    const result = await disableInviteLink(organizationId).catch(() => null);
    setBusy(null);
    if (result?.status !== 200) {
      toast.error(t("membersErrorLink"), { description: t(errorCopyKey(result ? String(result.body?.error ?? `HTTP ${result.status}`) : "NETWORK_ERROR")) });
      return;
    }
    setJoinToken(null);
    toast.success(t("membersLinkDisabled"));
  }

  return (
    <>
      <Button type="button" {...button} onClick={() => { onOpen?.(); openInvite(); }} />
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="sm:max-w-[520px]">
          {results ? (
            <>
              <DialogHeader>
                <DialogTitle>{t("membersInviteResultTitle")}</DialogTitle>
                {results.some((row) => !row.error) ? <DialogDescription>{t(emailInvites ? "membersInviteResultDesc" : "membersInviteShareLink")}</DialogDescription> : null}
              </DialogHeader>
              <ul className="max-h-72 divide-y divide-border overflow-y-auto border border-border" aria-label={t("membersInviteResultTitle")}>
                {results.map((row) => (
                  <li key={row.email} className="flex min-h-12 items-center gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground">{row.email}</span>
                      {row.error ? <span className="block text-2sm text-destructive">{t(row.error)}</span> : null}
                    </span>
                    {row.link ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => void copyLink(row.link ?? "", "email")}>
                        <Copy />
                        {t("membersCopyLink")}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={openInvite}>
                  {t("membersInviteAnother")}
                </Button>
                <Button type="button" onClick={() => setInviteOpen(false)}>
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
                      <p id="invite-email-error" role="alert" className="text-2sm text-destructive">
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
                  <PageLoadError
                    message={t("syncError", { error: t(errorCopyKey(joinTokenError)) })}
                    onRetry={() => void loadJoinToken()}
                  />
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
                      <Button type="button" variant="outline" onClick={() => void copyLink(joinLink(window.location.origin, joinToken), "link")}>
                        <Copy />
                        {t("membersCopyLink")}
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => setConfirmReset(true)}>
                        <RefreshCw />
                        {t("membersLinkResetBtn")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:bg-destructive/5 hover:text-destructive"
                        disabled={busy !== null}
                        onClick={() => void onDisableLink()}
                      >
                        <X />
                        {t("membersLinkDisableBtn")}
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button type="button" className="self-start" disabled={busy !== null} onClick={() => void onResetLink()}>
                    {busy === "link" ? <Loader2 className="animate-spin" /> : <Link2 />}
                    {t("membersLinkCreateBtn")}
                  </Button>
                )}
              </TabsContent>
            </Tabs>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmReset} onOpenChange={(open) => (busy === "link" ? undefined : setConfirmReset(open))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("membersLinkResetTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("membersLinkResetBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === "link"}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction disabled={busy === "link"} onClick={() => void onResetLink()}>
              {busy === "link" ? <Loader2 className="animate-spin" /> : null}
              {t("membersLinkResetBtn")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
