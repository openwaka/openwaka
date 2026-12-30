"use client";

import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";

import type { AccountRow, AccountTeammate } from "@/components/connector-shared";
import { PageLoadError } from "@/components/page-header";
import { PersonAvatar } from "@/components/person-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchOrgMembers, leaveConnectorAccount, saveConnectorAccountScope, shareConnectorAccount } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { isTeamPlaceholderEmail } from "@/lib/auth/placeholder-email";
import { DEPARTMENT_NAME, type Department } from "@/lib/departments";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { accountContentNotice } from "@/lib/mailbox-services";
import { visibleEmail } from "@/lib/utils";

type AccessScope = AccountRow["accessScope"];
type Member = { role: string; id: string; userId: string; user: { name: string; email: string } };

/** The API accepts at most this many teammates for one account. */
const MAX_TEAMMATES = 50;

const OPTIONS: AccessScope[] = ["personal", "shared", "department", "team"];
const OPTION_LABEL: Record<Exclude<AccessScope, "department">, TranslationKey> = {
  personal: "connectorAccessMe",
  shared: "connectorAccessTeammates",
  team: "connectorAccessTeam",
};

export function teammateName({ name, email }: Pick<AccountTeammate, "name" | "email">): string {
  return name || visibleEmail(email);
}

function failureKey({ status, body }: { status: number; body: Record<string, unknown> | null }): TranslationKey {
  return errorCopyKey(typeof body?.error === "string" ? body.error : { status });
}

/**
 * Who can use an account. Its managers pick one option: the owner, or for a team account its creator and the admins.
 * Their department is offered once they have one, and stays on an account shared with an earlier one. Taking a team account back makes it the picker's own. Other members see the options disabled. Nothing changes
 * until the choice is saved.
 */
export function ConnectorAccessForm({ organizationId, service, account, department, admin, onSaved }: {
  organizationId: string | null;
  service: string;
  account: AccountRow;
  /** The current member's own. */
  department: Department | null;
  /** The current member is an admin. Nobody is emailed about an admin's own change. */
  admin: boolean;
  onSaved: () => void;
}) {
  const { t } = useLocale();
  const savedIds = account.sharedWith.map((person) => person.memberId);
  const [choice, setChoice] = React.useState<AccessScope>(account.accessScope);
  const [selected, setSelected] = React.useState<string[]>(savedIds);
  const [saving, setSaving] = React.useState(false);
  const listChanged = selected.length !== savedIds.length || selected.some((id) => !savedIds.includes(id));
  const changed = choice === "shared" ? listChanged : choice !== account.accessScope;
  const shownDepartment = account.department ?? department;
  const departmentName = shownDepartment ? t(DEPARTMENT_NAME[shownDepartment]) : "";
  const sharesWithTeam = choice === "team" && account.isOwner;
  const seesAll = t(accountContentNotice(service));

  const save = async () => {
    if (!organizationId || !changed || saving) return;
    setSaving(true);
    const res = choice === "shared"
      ? await shareConnectorAccount(organizationId, service, account.id, selected)
      : await saveConnectorAccountScope(organizationId, service, account.id, choice, account.accessScope, shownDepartment);
    setSaving(false);
    if (res.status === 200) toast.success(t("connectorToastSaved"));
    else toast.error(t("connectorErrorSave"), { description: t(failureKey(res)) });
    onSaved();
  };
  const cancel = () => {
    setChoice(account.accessScope);
    setSelected(savedIds);
  };

  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <fieldset disabled={!account.canManage || saving}>
        <legend className="mb-3 text-sm font-medium">{t("connectorAccessWho")}</legend>
        <div className="flex rounded-lg bg-accent p-[3px] sm:w-fit dark:bg-muted">
          {OPTIONS.filter((option) => option !== "department" || shownDepartment).map((option) => (
            <label key={option} className="relative flex min-h-[30px] flex-auto items-center justify-center rounded-sm border border-transparent px-2 py-0.5 text-center text-[13px] font-medium text-foreground/70 has-checked:border-border has-checked:bg-card has-checked:text-foreground has-enabled:hover:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring sm:px-4 sm:text-sm">
              <input
                type="radio"
                name="account-access"
                value={option}
                checked={choice === option}
                // Changing the owner during a sign-in would fail that sign-in.
                disabled={option === "team" && account.isOwner && !account.canShareToTeam}
                onChange={() => setChoice(option)}
                className="absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
              />
              {option !== "department" ? t(OPTION_LABEL[option]) : shownDepartment === department ? t("connectorAccessDepartment", { department: departmentName }) : departmentName}
            </label>
          ))}
        </div>
      </fieldset>
      {choice === "shared" ? (
        <>
          <TeammatePicker organizationId={organizationId} saved={savedIds} selected={selected} disabled={saving} onChange={setSelected} />
          <p className="rounded-lg bg-muted px-4 py-3 text-sm">{seesAll}</p>
        </>
      ) : null}
      {sharesWithTeam ? (
        <div role="status" className="space-y-1 rounded-lg bg-muted px-4 py-3 text-sm">
          <p>{t("connectorAccessTeamConfirm")}</p>
          <p>{seesAll}</p>
        </div>
      ) : choice !== "shared" ? (
        <div className="space-y-1 text-[13px] text-muted-foreground">
          <p>{choice === "department" ? t("connectorAccessDepartmentHint", { department: departmentName }) : t(choice === "team" ? "connectorScopeTeamHint" : changed ? "connectorScopeSavePersonal" : "connectorScopePersonalHint")}</p>
          {choice === "department" ? <p>{seesAll}</p> : null}
          {choice === "department" && changed && !admin ? <p>{t("connectorAccessDepartmentEmail")}</p> : null}
        </div>
      ) : null}
      {account.canManage ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={saving || !changed}>{t(sharesWithTeam ? "connectorAccessTeamConfirmBtn" : "connectorSaveCredential")}</Button>
          {changed || choice !== account.accessScope ? <Button type="button" variant="ghost" disabled={saving} onClick={cancel}>{t("cancel")}</Button> : null}
        </div>
      ) : null}
    </form>
  );
}

export function TeammatePicker({ organizationId, saved, selected, disabled, onChange, docCreatorId, max = MAX_TEAMMATES, hint = "connectorAccessShareHint", autoFocus }: {
  docCreatorId?: string | null;
  max?: number;
  /** What the picked teammates can do, under the list. */
  hint?: TranslationKey;
  /** In a dialog of its own the search is where one begins, once the list is there. */
  autoFocus?: boolean;
  organizationId: string | null;
  saved: string[];
  selected: string[];
  disabled: boolean;
  onChange: (memberIds: string[]) => void;
}) {
  const { t, locale } = useLocale();
  const { data: session } = authClient.useSession();
  const [members, setMembers] = React.useState<Member[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [revision, setRevision] = React.useState(0);
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    void fetchOrgMembers(organizationId).then(({ status, body }) => {
      if (cancelled) return;
      const loaded = status === 200 && Array.isArray(body?.members);
      setFailed(!loaded);
      if (loaded) setMembers(body.members as Member[]);
    });
    return () => { cancelled = true; };
  }, [organizationId, revision]);

  if (failed) return <PageLoadError message={t("membersLoadError")} onRetry={() => { setFailed(false); setRevision(revision + 1); }} />;
  if (!members || !session) return <Skeleton className="h-40 w-full" />;

  const forDoc = docCreatorId !== undefined;
  const needle = query.trim().toLowerCase();
  // People who already have access come first, so removing one never needs a search.
  const people = members
    .filter(({ id, role, userId, user }) => forDoc
      ? userId !== docCreatorId && (role !== "admin" || saved.includes(id))
      : userId !== session.user.id && !isTeamPlaceholderEmail(user.email))
    .filter(({ user }) => [user.name, visibleEmail(user.email)].some((text) => text.toLowerCase().includes(needle)))
    .sort((left, right) => Number(saved.includes(right.id)) - Number(saved.includes(left.id)) || teammateName(left.user).localeCompare(teammateName(right.user), locale));
  return (
    <div className="w-full space-y-3">
      <div className="flex items-center gap-3">
        <Input type="search" autoFocus={autoFocus} className="min-w-0 flex-1" placeholder={t("connectorShareSearch")} aria-label={t("connectorShareSearch")}
          value={query} onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
        {!forDoc && <span role="status" className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{t("connectorShareSelected", { count: selected.length, max })}</span>}
      </div>
      <ul aria-label={t("connectorAccessTeammates")} className={`divide-y divide-border overflow-y-auto rounded-xl border border-border bg-card ${forDoc ? "max-h-[172px]" : "max-h-[286px]"}`}>
        {people.length === 0 ? <li className="p-6 text-center text-sm text-muted-foreground">{t("connectorShareEmpty")}</li> : null}
        {people.map(({ id, userId, user }) => {
          const checked = selected.includes(id);
          const rowDisabled = disabled || (!forDoc && !checked && selected.length >= max);
          const name = teammateName(user), email = visibleEmail(user.email);
          return (
            <li key={id}>
              <label className="group/row relative flex h-14 cursor-pointer items-center gap-3 px-4 transition-colors has-disabled:cursor-default has-enabled:hover:bg-accent/50 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring">
                <input
                  type="checkbox"
                  className="absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
                  checked={checked}
                  disabled={rowDisabled}
                  onChange={() => onChange(checked ? selected.filter((memberId) => memberId !== id) : [...selected, id])}
                />
                <span
                  aria-hidden
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors",
                    checked
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input bg-background group-hover/row:border-foreground/30",
                    rowDisabled && "opacity-50",
                  )}
                >
                  {checked ? <Check className="size-3 stroke-[2.75]" /> : null}
                </span>
                <PersonAvatar id={userId} label={name} className="size-7 text-xs" />
                <span className="min-w-0">
                  <span className="block truncate text-sm leading-5 font-medium text-foreground">{name}</span>
                  {email && email !== name ? <span className="block truncate text-[13px] leading-4 text-muted-foreground">{email}</span> : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {!forDoc && <p className="text-[13px] text-muted-foreground">{t(hint)}</p>}
    </div>
  );
}

/** What a teammate sees on an account shared with them: whose it is, and a way to give it up unless they have it through their department. */
export function SharedWithYou({ organizationId, service, account, owner, onLeft }: {
  organizationId: string | null;
  service: string;
  account: AccountRow;
  owner: AccountTeammate;
  onLeft: () => void;
}) {
  const { t } = useLocale();
  const [confirming, setConfirming] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);
  const name = teammateName(owner);
  const leave = async () => {
    if (!organizationId || leaving) return;
    setLeaving(true);
    const res = await leaveConnectorAccount(organizationId, service, account.id);
    setLeaving(false);
    // 404: the owner already stopped sharing it.
    if (res.status !== 200 && res.status !== 404) {
      toast.error(t("connectorErrorSave"), { description: t(failureKey(res)) });
      return;
    }
    toast.success(t("connectorToastLeft", { name: account.label }));
    onLeft();
  };
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar id={owner.userId} label={name} className="size-7 text-xs" />
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{t(account.department ? "connectorSharedWithYourDepartment" : "connectorSharedWithYou", { name })}</p>
          {confirming ? <p role="status" className="text-[13px] text-muted-foreground">{t("connectorLeaveConfirm", { name })}</p> : null}
        </div>
      </div>
      {account.department ? null : confirming ? (
        <div className="flex shrink-0 gap-2">
          <Button type="button" size="sm" variant="outline" disabled={leaving} onClick={() => setConfirming(false)}>{t("cancel")}</Button>
          <Button type="button" size="sm" variant="destructive" autoFocus disabled={leaving} onClick={() => void leave()}>{t("connectorOAuthRemoveConfirmBtn")}</Button>
        </div>
      ) : (
        <Button type="button" size="sm" variant="ghost" className="shrink-0 self-start text-muted-foreground max-sm:-ml-3 sm:self-center" onClick={() => setConfirming(true)}>{t("connectorLeave")}</Button>
      )}
    </section>
  );
}
