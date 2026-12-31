"use client";

import { useState } from "react";
import { Check, Copy, Link2, Loader2, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";

import { PageLoadError } from "@/components/page-header";
import {
  AlertDialog,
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
import { useCopy } from "@/lib/use-copy";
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

/** Copies and says so on the button or row called `id`. A link that cannot be copied is shown, to copy by hand. */
export function useCopyInviteLink(organizationId: string | null) {
  const { t } = useLocale();
  const { copied, copy } = useCopy();
  async function copyLink(link: string, kind: "link" | "email", id: string) {
    const ok = await copy(link, id);
    if (ok) trackProductEvent("waka_invite_link_copied", { org_id: organizationId, link_kind: kind });
    else toast.error(t("membersCopyFailed"), { description: link });
    return ok;
  }
  return { copied, copyLink };
}

/** What is asked before it is done, with the reason under it when it did not work. */
export function ConfirmDialog({ open, title, body, action, safe = false, busy, error, onConfirm, onClose }: {
  open: boolean;
  title: string | undefined;
  body: string | undefined;
  action: string | undefined;
  safe?: boolean;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next || busy ? undefined : onClose())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
          <Button variant={safe ? "default" : "destructive"} disabled={busy} focusableWhenDisabled onClick={onConfirm}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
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
  const { copied, copyLink } = useCopyInviteLink(organizationId);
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
  const [linkError, setLinkError] = useState<string | null>(null);
  /** What was asked last about the link, which stays while its dialog closes, and why the answer to it did not work. */
  const [asked, setAsked] = useState<"reset" | "off">("reset");
  const [askOpen, setAskOpen] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);

  /** `keep` has the addresses that were not invited, so that nobody types them again. */
  function openInvite(keep: readonly string[] = []) {
    setEmailsText(keep.join("\n"));
    setEmailError(null);
    if (!keep.length) setInviteRole("member");
    setResults(null);
    setInviteTab("email");
    // Removing a teammate can revoke the link while the dialog is closed.
    setJoinToken(undefined);
    setJoinTokenError(null);
    setLinkError(null);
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
    const failures = done.filter((row) => row.error);
    if (failures.length < done.length) {
      setResults(done);
      onInvited?.();
      return;
    }
    // Nobody was invited: stay in the form, with the addresses in it and the reason under them.
    const reasons = new Set(failures.map((row) => row.error!));
    setEmailError([t("membersErrorInvite"), ...(reasons.size === 1 ? [t([...reasons][0]!)] : failures.map((row) => `${row.email}: ${t(row.error!)}`))].join("\n"));
  }

  async function loadJoinToken() {
    setJoinTokenError(null);
    const result = await fetchInviteLink(organizationId).catch(() => null);
    const token = result?.status === 200 ? result.body?.token : undefined;
    if (typeof token === "string" || token === null) setJoinToken(token);
    else setJoinTokenError(result ? String(result.body?.error ?? `HTTP ${result.status}`) : "NETWORK_ERROR");
  }

  /** Creates the link, makes a new one in its place, or turns it off. */
  async function changeLink(off = false): Promise<string | null> {
    if (busy) return null;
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

  function ask(question: "reset" | "off") {
    setAskError(null);
    setAsked(question);
    setAskOpen(true);
  }

  async function onConfirm() {
    if (busy) return;
    setAskError(null);
    const failure = await changeLink(asked === "off");
    if (failure) setAskError(failure);
    else setAskOpen(false);
  }

  const failed = (results ?? []).filter((row) => row.error);

  return (
    <>
      <Button type="button" {...button} onClick={() => { onOpen?.(); openInvite(); }} />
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
                      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => ask("reset")}>
                        <RefreshCw />
                        {t("membersLinkResetBtn")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:bg-destructive/5 hover:text-destructive"
                        disabled={busy !== null}
                        onClick={() => ask("off")}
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

      <ConfirmDialog
        open={askOpen}
        title={t(asked === "reset" ? "membersLinkResetTitle" : "membersLinkOffTitle")}
        body={t(asked === "reset" ? "membersLinkResetBody" : "membersLinkOffBody")}
        action={t(asked === "reset" ? "membersLinkResetBtn" : "membersLinkDisableBtn")}
        busy={busy === "link"}
        error={askError}
        onConfirm={() => void onConfirm()}
        onClose={() => setAskOpen(false)}
      />
    </>
  );
}
