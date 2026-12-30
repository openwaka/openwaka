"use client";

import { accessFailureReason } from "@/lib/analytics/access-reason";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, LogOut, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { AccountContext } from "@/components/account-context";
import { AccountUsage } from "@/components/account-usage";
import { AppearanceSettings } from "@/components/appearance-settings";
import { BrowserSignIns } from "@/components/browser-sign-ins";
import { MicrosoftAccount } from "@/components/microsoft-account";
import { OrgAvatar } from "@/components/org-avatar";
import { PageHeader } from "@/components/page-header";
import { PersonAvatar } from "@/components/person-avatar";
import { SignedInDevices } from "@/components/signed-in-devices";
import { AvatarPicker } from "@/components/avatar-picker";
import { squareCanvas } from "@/lib/avatar-canvas";
import { AVATAR_ACCEPT, AVATAR_INPUT_MAX_BYTES, AVATAR_REQUEST_MAX_BYTES, AVATAR_SIZE } from "@/lib/avatar-upload";
import { SettingRow, SettingsSection, settingsPanel, SwitchRow } from "@/components/settings-panel";
import { TimeZonePicker } from "@/components/time-zone-picker";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useBrowserTimeZone } from "@/hooks/use-browser-time-zone";
import { useSwitchLocale } from "@/hooks/use-switch-locale";
import { useTabParam } from "@/hooks/use-tab-param";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth/client";
import { CONSOLE_HOME, DELETE_ACCOUNT_SECTION } from "@/lib/auth/post-auth-destination";
import { billingCopy } from "@/lib/billing-copy";
import { DEPARTMENTS, DEPARTMENT_NAME, isDepartment } from "@/lib/departments";
import { LoadError, useOrgResource } from "@/lib/org-data";
import { HIGH_SPEND_CREDITS } from "@/lib/task-summary-limits";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { isLocale, LOCALES, LOCALE_LABELS, type Locale } from "@/lib/locale";
import { canonicalTimeZone, looksLikeIana, timeZoneOptions } from "@/lib/time-zone";
import { visibleEmail } from "@/lib/utils";
import { isWhatsappPlaceholderEmail } from "@/lib/auth/placeholder-email";

function roleKey(role: string | null): TranslationKey {
  if (role === "admin") return "orgsRoleAdmin";
  return "orgsRoleMember";
}

/** Language names use their own endonyms in every locale. */
const LANGUAGES: { value: Locale; label: string }[] = [
  { value: "en", label: "English" },
  { value: "zh", label: "简体中文" },
  { value: "pt-BR", label: "Português (Brasil)" },
  { value: "de", label: "Deutsch" },
];

const panel = settingsPanel;
const DELETE_ID = DELETE_ACCOUNT_SECTION.split("#")[1];
const Section = SettingsSection;

/** Four times the final size, so that the server's own resize still has detail to work with. */
async function smallerPhoto(file: File): Promise<Blob> {
  const canvas = await squareCanvas(file, AVATAR_SIZE * 4);
  // A browser that cannot write WebP returns a PNG here.
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
  if (!blob) throw new Error("photo_invalid");
  return blob;
}

/**
 * emailCodes: this deployment sends email codes (not password mode), so a WhatsApp-only account can add an email.
 * microsoft: this deployment offers sign-in with Microsoft Teams, so a Microsoft account can be connected.
 * creditUsd: the value of a credit, null when billing is off and there is no usage to show.
 */
export function AccountPanel({ emailCodes, microsoft, creditUsd }: { emailCodes: boolean; microsoft: boolean; creditUsd: string | null }) {
  const [requestedTab, changeTab] = useTabParam("profile");
  const { locale, t } = useLocale();
  const switchLocale = useSwitchLocale();
  const router = useRouter();
  const workbench = useWorkbenchOrg();
  const { data: session, isPending, refetch } = authClient.useSession();
  const [addingEmail, setAddingEmail] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const user = session?.user as (NonNullable<typeof session>["user"] & { timeZone?: string | null }) | undefined;
  // Show the selected time zone immediately. If saving fails, restore the account time zone, falling back to the team's zone and then UTC.
  const [zoneDraft, setZoneDraft] = useState<string | null>(null);
  const browserZone = useBrowserTimeZone();
  const effectiveZone = useMemberTimeZone();
  const zone = zoneDraft ?? effectiveZone;
  const [savingZone, setSavingZone] = useState(false);
  // Name being edited. Null means the input matches the account name.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [nameError, setNameError] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [summaryEnabled, setSummaryEnabled] = useState<boolean | null>(null);
  const [savingSummary, setSavingSummary] = useState(false);
  const loaded = !isPending && Boolean(user);
  const summaryVisible = summaryEnabled !== null;

  useEffect(() => {
    if (!loaded) return;
    let active = true;
    fetch("/api/me/task-summary", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() as Promise<{ enabled: boolean }> : null))
      .then((data) => {
        if (active) setSummaryEnabled(typeof data?.enabled === "boolean" ? data.enabled : null);
      })
      .catch(() => { if (active) setSummaryEnabled(null); });
    return () => { active = false; };
  }, [loaded, user?.id, workbench.orgId]);

  async function onToggleTaskSummary(next: boolean) {
    if (savingSummary) return;
    const previous = summaryEnabled;
    setSummaryEnabled(next);
    setSavingSummary(true);
    try {
      const res = await fetch("/api/me/task-summary", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) throw new Error("request_failed");
      toast.success(t(next ? "accountTaskSummaryEnabled" : "accountTaskSummaryDisabled"));
    } catch {
      setSummaryEnabled(previous);
      toast.error(t("accountTaskSummaryError"));
    } finally {
      setSavingSummary(false);
    }
  }

  // The link to this section opens the page before the section is there to scroll to. The lists above it load later and
  // push it down, so the page stays with it until the person does something.
  useEffect(() => {
    const target = window.location.hash.slice(1);
    const section = loaded && (target === DELETE_ID || target === "task-summaries") ? document.getElementById(target) : null;
    if (!section?.parentElement) return;
    const observer = new ResizeObserver(() => section.scrollIntoView());
    observer.observe(section.parentElement);
    const done = new AbortController();
    const stop = () => { observer.disconnect(); done.abort(); };
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      window.addEventListener(type, stop, { passive: true, signal: done.signal });
    }
    return stop;
  }, [loaded, summaryVisible]);

  async function onPhoto(file: File | null) {
    if (savingPhoto) return;
    if (file && (file.size > AVATAR_INPUT_MAX_BYTES || !AVATAR_ACCEPT.split(",").includes(file.type))) {
      toast.error(t("memberPhotoInvalid"));
      return;
    }
    setSavingPhoto(true);
    try {
      // Send the original bytes, so the server validates the real source, unless they do not fit in one request.
      const body = file && file.size > AVATAR_REQUEST_MAX_BYTES ? await smallerPhoto(file) : file;
      const result = await fetch("/api/me/photo", { method: file ? "PUT" : "DELETE", body });
      if (!result.ok) throw new Error("photo_invalid");
      await refetch();
      toast.success(t(file ? "teamAvatarUpdated" : "teamAvatarRemoved"));
    } catch {
      toast.error(t("memberPhotoInvalid"));
    } finally {
      setSavingPhoto(false);
    }
  }

  async function onSaveZone(next: string) {
    if (!looksLikeIana(next) || savingZone || next === zone) return;
    const previous = zoneDraft;
    setZoneDraft(next);
    setSavingZone(true);
    const result = await authClient.updateUser({ timeZone: next }).catch((error: unknown) => ({ error: { message: error instanceof Error ? error.message : undefined } }));
    setSavingZone(false);
    if (result.error) {
      setZoneDraft(previous);
      toast.error(t("accountErrorTimeZone"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    trackProductEvent("waka_preference_changed", { scope: "account", setting_class: "time_zone" });
    const picked = timeZoneOptions(locale, [next])[0];
    toast.success(t("accountTimeZoneChanged", { city: picked?.city ?? next, offset: picked?.offset ?? "" }));
  }

  async function onSaveLocale(next: Locale) {
    if (next === locale) return;
    const result = await switchLocale(next);
    if (result?.error) toast.error(t("accountErrorLanguage"), { description: t(errorCopyKey(result.error)) });
  }

  async function onSaveName() {
    if (nameDraft === null || savingName || !user) return;
    const next = nameDraft.trim();
    if (!next) {
      setNameError(true);
      return;
    }
    if (next === user.name) {
      setNameDraft(null);
      return;
    }
    setSavingName(true);
    const result = await authClient.updateUser({ name: next }).catch((error: unknown) => ({ error: { message: error instanceof Error ? error.message : undefined } }));
    setSavingName(false);
    if (result.error) {
      toast.error(t("accountErrorName"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    setNameDraft(next);
    toast.success(t("accountNameSaved"));
  }

  async function onSwitch(organizationId: string) {
    if (switchingId || organizationId === workbench.orgId) return;
    setSwitchingId(organizationId);
    const active = await authClient.organization.setActive({ organizationId });
    if (active.error) {
      setSwitchingId(null);
      toast.error(t("accountErrorSwitch"), { description: t(errorCopyKey(active.error)) });
      return;
    }
    trackProductEvent("waka_team_switched", { org_id: organizationId, entry_point: "account", team_count: workbench.organizations.length });
    workbench.refresh();
    router.push(CONSOLE_HOME);
    router.refresh();
  }

  async function onLeave() {
    if (!workbench.orgId || leaving) return;
    setLeaving(true);
    const result = await authClient.organization
      .leave({ organizationId: workbench.orgId })
      .catch((error: unknown) => ({ error: { message: error instanceof Error ? error.message : undefined } }));
    setLeaving(false);
    if (result.error) {
      toast.error(t("membersErrorLeave"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    setConfirmLeave(false);
    workbench.refresh();
    router.push(CONSOLE_HOME);
    router.refresh();
  }

  async function onSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    const result = await authClient.signOut();
    if (result.error) {
      setSigningOut(false);
      toast.error(t("accountErrorSignOut"), { description: t(errorCopyKey(result.error)) });
      return;
    }
    router.replace("/login");
    router.refresh();
  }

  if (isPending || !user) {
    return (
      <div aria-busy="true" className="mx-auto flex w-full max-w-[896px] flex-col gap-9">
        <PageHeader title={t("accountTitle")} />
        <Section title={t("accountProfile")}>
          <div aria-hidden className={panel}>
            {[0, 1, 2, 3, 4].map((index) => (
              <div key={index} className="flex h-16 items-center justify-between gap-6 px-5">
                <Skeleton className="h-3.5 w-16" />
                <Skeleton className="h-9 w-full max-w-[300px]" />
              </div>
            ))}
          </div>
        </Section>
      </div>
    );
  }

  const browserIsCurrent = browserZone ? canonicalTimeZone(browserZone) === canonicalTimeZone(zone) : true;
  const currentOrg = workbench.organizations.find((org) => org.id === workbench.orgId) ?? null;
  const nameValue = nameDraft ?? user.name;

  const usage = creditUsd !== null && workbench.orgId ? { creditUsd, orgId: workbench.orgId } : null;
  const showContext = workbench.orgId && requestedTab === "context";
  const showUsage = usage && requestedTab === "usage";
  const header = (
    <PageHeader
      title={t("accountTitle")}
      actions={
        <>
          {workbench.orgId ? (
            <Tabs className="max-sm:[&_[role=tab]]:px-2" value={showUsage ? "usage" : showContext ? "context" : "profile"} onValueChange={changeTab}>
              <TabsList aria-label={t("accountTitle")}>
                <TabsTrigger value="profile">{t("accountTitle")}</TabsTrigger>
                <TabsTrigger value="context">{t("accountContext")}</TabsTrigger>
                {usage ? <TabsTrigger value="usage">{billingCopy(locale).usage}</TabsTrigger> : null}
              </TabsList>
            </Tabs>
          ) : null}
          <Button type="button" variant="outline" disabled={signingOut} onClick={() => void onSignOut()}>
            <LogOut />
            {signingOut ? t("accountSigningOut") : t("accountSignOut")}
          </Button>
        </>
      }
    />
  );
  if (showUsage || showContext) {
    return (
      <div className="mx-auto flex w-full max-w-[896px] flex-col gap-9">
        {header}
        {showUsage ? <AccountUsage key={usage.orgId} {...usage} /> : (
          <AccountContext key={workbench.orgId} orgId={workbench.orgId!} userId={user.id} />
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[896px] flex-col gap-9">
      {header}

      <Section title={t("accountProfile")}>
        <div className={panel}>
          <SettingRow label={t("teamAvatar")}>
            <div className="flex flex-wrap items-center gap-3">
              <PersonAvatar id={user.id} label={nameValue || visibleEmail(user.email)} className="size-[38px] text-[15px]" />
              <AvatarPicker present={!!user.image?.startsWith("/api/members/")} busy={savingPhoto} testId="member-avatar-input"
                onPick={(file) => void onPhoto(file)} onRemove={() => void onPhoto(null)} />
            </div>
          </SettingRow>
          <SettingRow label={t("accountName")} labelFor="account-name">
            <form
              className="flex items-center gap-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                void onSaveName();
              }}
            >
              <Input
                id="account-name"
                value={nameValue}
                autoComplete="name"
                disabled={savingName}
                aria-invalid={nameError || undefined}
                aria-describedby={nameError ? "account-name-error" : undefined}
                onChange={(event) => {
                  setNameDraft(event.target.value);
                  if (nameError) setNameError(false);
                }}
                onBlur={() => void onSaveName()}
              />
            </form>
            {nameError ? (
              <p id="account-name-error" role="alert" className="mt-1.5 text-[13px] text-destructive">
                {t("accountNameRequired")}
              </p>
            ) : null}
          </SettingRow>
          {visibleEmail(user.email) ? (
            <SettingRow label={t("accountEmail")}>
              <span className="block truncate text-sm text-foreground/80">{user.email}</span>
            </SettingRow>
          ) : emailCodes && isWhatsappPlaceholderEmail(user.email) ? (
            <SettingRow label={t("accountEmail")}>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-muted-foreground">{t("accountEmailNotAdded")}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => setAddingEmail(true)}>
                  {t("accountAddEmail")}
                </Button>
              </div>
            </SettingRow>
          ) : null}
          {microsoft ? <MicrosoftAccount /> : null}
          <SettingRow label={t("membersRoleLabel")}>
            <span className="block text-sm text-foreground/80">{workbench.role ? t(roleKey(workbench.role)) : "—"}</span>
          </SettingRow>
          {workbench.orgId ? <DepartmentSetting key={workbench.orgId} orgId={workbench.orgId} /> : null}
          <SettingRow label={t("accountLanguage")}>
            <Select value={locale} onValueChange={(next) => (isLocale(next) ? void onSaveLocale(next) : undefined)}>
              <SelectTrigger className="w-full" aria-label={t("accountLanguage")}>
                <SelectValue>{(value) => isLocale(value) ? LOCALE_LABELS[value] : ""}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                {LOCALES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {LOCALE_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingRow label={t("accountTimeZone")} hint={t("accountTimeZoneHint")}>
            <TimeZonePicker value={zone} browserZone={browserZone} busy={savingZone} onChange={(next) => void onSaveZone(next)} />
            {browserZone && !browserIsCurrent ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="mt-1.5 h-auto px-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                disabled={savingZone}
                onClick={() => void onSaveZone(browserZone)}
              >
                {t("accountTimeZoneUseBrowser", { tz: browserZone })}
              </Button>
            ) : null}
          </SettingRow>
          {summaryVisible ? (
            <div id="task-summaries" className="scroll-mt-16 md:scroll-mt-0">
              <SwitchRow
                label={t("accountTaskSummary")}
                hint={t("accountTaskSummaryHint", { limit: HIGH_SPEND_CREDITS.toLocaleString(locale) })}
                checked={summaryEnabled}
                disabled={savingSummary}
                onChange={(next) => void onToggleTaskSummary(next)}
              />
            </div>
          ) : null}
        </div>
      </Section>

      <AppearanceSettings />

      {workbench.orgId ? <BrowserSignIns key={workbench.orgId} orgId={workbench.orgId} /> : null}

      <SignedInDevices />

      <Section title={t("accountOrganizations")}>
        {workbench.organizations.length === 0 ? (
          <Link href="/onboarding/org" className="text-sm underline-offset-4 hover:underline">
            {t("orgCreateLink")}
          </Link>
        ) : (
          <ul className={panel}>
            {workbench.organizations.map((org) => {
              const current = org.id === workbench.orgId;
              return (
                <li key={org.id} className="flex min-h-16 items-center gap-3 px-5 py-3">
                  <OrgAvatar orgId={org.id} name={org.name} logo={org.logo} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{org.name}</span>
                    <span className="text-[13px] text-muted-foreground">{t(roleKey(org.role))}</span>
                  </span>
                  {current ? (
                    <Badge variant="secondary">{t("accountCurrentOrg")}</Badge>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={Boolean(switchingId)}
                      onClick={() => void onSwitch(org.id)}
                    >
                      {switchingId === org.id ? t("accountSwitching") : t("accountSwitch")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {currentOrg ? (
        <Section title={t("membersLeave")}>
          <div className={panel}>
            <div className="flex min-h-16 items-center gap-6 px-5 py-3">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {t("accountLeaveOrg", { org: currentOrg.name })}
              </span>
              <Button type="button" variant="destructive" onClick={() => setConfirmLeave(true)}>
                {t("membersLeave")}
              </Button>
            </div>
          </div>
        </Section>
      ) : null}

      <Section id={DELETE_ID} title={t("accountDeleteSection")}>
        <div className={panel}>
          <div className="flex flex-col gap-3 px-5 py-3.5 sm:min-h-16 sm:flex-row sm:items-center sm:gap-6">
            <div className="min-w-0 flex-1 space-y-[3px]">
              <p className="text-sm font-medium text-foreground">{t("accountDelete")}</p>
              <p className="text-[13px] text-muted-foreground">{t("accountDeleteHint")}</p>
            </div>
            <div className="shrink-0">
              <Button
                type="button"
                variant="destructive"
                data-testid="account-delete-open"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 />
                {t("accountDelete")}
              </Button>
            </div>
          </div>
        </div>
      </Section>

      {deleteOpen ? (
        <DeleteAccountDialog
          onClose={() => setDeleteOpen(false)}
          onNavigateOrg={async (orgId, path) => {
            setDeleteOpen(false);
            if (orgId && orgId !== workbench.orgId) {
              await authClient.organization.setActive({ organizationId: orgId }).catch(() => {});
              workbench.refresh();
            }
            router.push(path);
          }}
        />
      ) : null}

      {addingEmail ? (
        <AddEmailDialog
          onClose={() => setAddingEmail(false)}
          onAdded={async () => {
            setAddingEmail(false);
            await refetch();
            toast.success(t("accountAddEmailSaved"));
          }}
        />
      ) : null}

      <AlertDialog
        open={confirmLeave}
        onOpenChange={(open) => {
          if (!open && !leaving) setConfirmLeave(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("membersLeaveConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("membersLeaveConfirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={leaving}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground [background-image:none] hover:bg-destructive/90"
              disabled={leaving}
              onClick={() => void onLeave()}
            >
              {leaving ? <Loader2 className="animate-spin" /> : null}
              {t("membersLeave")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Keyed by team so an old team's read or save cannot replace the open team's selection. */
function DepartmentSetting({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const [saving, setSaving] = useState(false);
  const url = `/api/orgs/${orgId}/member-department`;
  const { data, error, reload, update } = useOrgResource<{ department: string | null }>({
    key: url,
    load: async () => {
      const response = await fetch(url);
      if (!response.ok) throw new LoadError(response.status, "request_failed");
      return response.json();
    },
  });
  async function save(value: string | null) {
    const department = value === "" ? null : value;
    if (saving || !data || department === data.department || (department !== null && !isDepartment(department))) return;
    setSaving(true);
    try {
      const response = await fetch(url, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ department }),
      });
      if (!response.ok) throw new Error("request_failed");
      const saved = await response.json() as { department: string | null };
      await update(() => saved);
      toast.success(t("accountDepartmentSaved"));
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setSaving(false);
    }
  }
  return (
    <SettingRow label={t("accountDepartment")}>
      <Select value={data?.department ?? ""} disabled={!data || saving || !!error} onValueChange={(value) => void save(value)}>
        <SelectTrigger className="w-full" aria-label={t("accountDepartment")} aria-busy={!data || saving}>
          <SelectValue>{(value) => !data ? "—" : isDepartment(value) ? t(DEPARTMENT_NAME[value]) : t("accountDepartmentNotSet")}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start">
          <SelectItem value="">{t("accountDepartmentNotSet")}</SelectItem>
          {DEPARTMENTS.map((value) => <SelectItem key={value} value={value}>{t(DEPARTMENT_NAME[value])}</SelectItem>)}
        </SelectContent>
      </Select>
      {error ? <div role="alert" className="mt-1.5 flex items-center gap-2 text-[13px] text-destructive">
        {t("errorGeneric")}
        <Button variant="link" size="xs" onClick={() => void reload()}>{t("loginRetry")}</Button>
      </div> : null}
    </SettingRow>
  );
}

/** Better Auth's answer when the address already has an account. */
function addEmailErrorKey(error: { code?: string; message?: string; status?: number }, fallback: TranslationKey): TranslationKey {
  if (error.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" || error.code === "USER_ALREADY_EXISTS"
      || /already (in use|exists)/i.test(error.message ?? "")) {
    return "accountAddEmailInUse";
  }
  const key = errorCopyKey(error);
  return key === "errorGeneric" || key === "errorServer" ? fallback : key;
}

/** WhatsApp-only account: send a code to the new address, then confirm it (Better Auth email OTP change-email). */
function AddEmailDialog({ onClose, onAdded }: { onClose(): void; onAdded(): Promise<void> }) {
  const { t } = useLocale();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const newEmail = email.trim().toLowerCase();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (step === "email" && !/^[^\s@]+@[^\s@]+$/.test(newEmail)) {
      setError("loginErrorInvalidEmail");
      return;
    }
    if (step === "code" && code.length !== 6) {
      setError("loginErrorCodeIncomplete");
      return;
    }
    setBusy(true);
    const result = step === "email"
      ? await authClient.emailOtp.requestEmailChange({ newEmail })
      : await authClient.emailOtp.changeEmail({ newEmail, otp: code });
    if (step === "email") trackProductEvent("waka_code_requested", { purpose: "change_email", outcome: result.error ? "rejected" : "accepted", ...(result.error && { reason: accessFailureReason(result.error) }) });
    if (result.error) {
      setBusy(false);
      setError(addEmailErrorKey(result.error, step === "email" ? "loginErrorSendCode" : "loginErrorCodeInvalid"));
      if (step === "code") setCode("");
      return;
    }
    if (step === "email") {
      setBusy(false);
      setCode("");
      setStep("code");
      return;
    }
    await onAdded();
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <form className="flex flex-col gap-4" noValidate onSubmit={(event) => void submit(event)}>
          <DialogHeader>
            <DialogTitle>{t("accountAddEmail")}</DialogTitle>
            <DialogDescription>
              {step === "email" ? t("accountAddEmailHint") : t("accountAddEmailCodeHint", { email: newEmail })}
            </DialogDescription>
          </DialogHeader>
          {step === "email" ? (
            <div className="flex flex-col gap-2">
              <label htmlFor="account-add-email" className="text-[13px] font-medium">{t("accountEmail")}</label>
              <Input
                id="account-add-email"
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="name@company.com"
                autoFocus
                value={email}
                disabled={busy}
                aria-invalid={Boolean(error) || undefined}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="account-add-email-code" className="text-[13px] font-medium">{t("loginCodeLabel")}</label>
                <button
                  type="button"
                  className="text-[13px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  disabled={busy}
                  onClick={() => { setStep("email"); setError(null); }}
                >
                  {t("loginChangeEmail")}
                </button>
              </div>
              <Input
                id="account-add-email-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                className="text-center text-lg tracking-[0.5em] tabular-nums"
                value={code}
                disabled={busy}
                aria-invalid={Boolean(error) || undefined}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            </div>
          )}
          {error ? <p role="alert" className="text-sm text-destructive">{t(error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t("cancel")}</Button>
            <Button type="submit" disabled={busy} aria-busy={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {step === "email" ? t("accountAddEmailSend") : t("accountAddEmailConfirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type AccountDeletionPreviewData = {
  canDelete: boolean;
  blockedOrgs: Array<{ id: string; name: string }>;
  billingBlockedOrgs: Array<{ id: string; name: string; reason: "active_subscription" | "unpaid_pix_upgrade" }>;
  orgsToDelete: Array<{ id: string; name: string; hasSlack: boolean; slackPlaceholderCount: number }>;
  orgsToLeave: Array<{ id: string; name: string }>;
  verificationMode: "email_otp" | "password" | "fresh_whatsapp_session" | "fresh_session";
  sessionFresh: boolean;
  email: string | null;
};

function DeleteAccountDialog({
  onClose,
  onNavigateOrg,
}: {
  onClose(): void;
  onNavigateOrg(orgId: string | null, path: string): Promise<void>;
}) {
  const { t } = useLocale();
  const [preview, setPreview] = useState<AccountDeletionPreviewData | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [version, setVersion] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/me/deletion-preview", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as AccountDeletionPreviewData;
      })
      .then((data) => {
        if (!cancelled) {
          setLoadError(false);
          setPreview(data);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  async function onSendCode() {
    if (sendingCode || deleting) return;
    setSendingCode(true);
    setErrorKey(null);
    try {
      const res = await fetch("/api/me/deletion-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "account" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErrorKey(errorCopyKey({ code: data.error, status: res.status }));
        return;
      }
      setCodeSent(true);
    } catch {
      setErrorKey("errorNetwork");
    } finally {
      setSendingCode(false);
    }
  }

  async function onConfirmDelete(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || !preview.canDelete || deleting) return;
    setDeleting(true);
    setErrorKey(null);
    try {
      const payload: Record<string, unknown> = {
        acknowledgeOrgsToDelete: preview.orgsToDelete.map((o) => o.id),
      };
      if (preview.verificationMode === "email_otp") payload.code = code.trim();
      else if (preview.verificationMode === "password") payload.password = password;
      else payload.confirmText = confirmText.trim();

      const res = await fetch("/api/me", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      if (!res.ok) {
        const key = errorCopyKey({ code: data.code ?? data.error, status: res.status });
        setErrorKey(key);
        if (data.error === "deletion_plan_changed" || data.error === "sole_admin_blocked" || data.error === "active_subscription") {
          setVersion((v) => v + 1);
        }
        setDeleting(false);
        return;
      }
      window.location.assign("/login?deleted=1");
    } catch {
      setErrorKey("errorNetwork");
      setDeleting(false);
    }
  }

  const readyToSubmit = Boolean(
    preview?.canDelete
    && (
      (preview.verificationMode === "email_otp" && code.trim().length === 6)
      || (preview.verificationMode === "password" && password.length > 0)
      || ((preview.verificationMode === "fresh_whatsapp_session" || preview.verificationMode === "fresh_session") && preview.sessionFresh && confirmText.trim() === "DELETE")
    ),
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !deleting) onClose(); }}>
      <DialogContent className="sm:max-w-[520px]" data-testid="account-delete-dialog">
        <form className="flex flex-col gap-4" onSubmit={(event) => void onConfirmDelete(event)}>
          <DialogHeader>
            <DialogTitle>{t("accountDeleteTitle")}</DialogTitle>
            <DialogDescription>{t("accountDeleteBody")}</DialogDescription>
          </DialogHeader>

          {loadError ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-3">
              <p className="text-sm text-destructive">{t("accountDeleteLoadError")}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => { setLoadError(false); setVersion((v) => v + 1); }}>
                {t("loginRetry")}
              </Button>
            </div>
          ) : !preview ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>{t("accountDeleteLoading")}</span>
            </div>
          ) : (
            <div className="flex flex-col gap-3.5 text-sm">
              {preview.blockedOrgs.length > 0 ? (
                <div role="alert" data-testid="account-delete-blocked-admin" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3.5">
                  <p className="font-medium text-destructive">{t("accountDeleteBlockedAdminTitle")}</p>
                  <p className="text-[13px] text-muted-foreground">{t("accountDeleteBlockedAdminBody")}</p>
                  <ul className="space-y-1.5">
                    {preview.blockedOrgs.map((org) => (
                      <li key={org.id} className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">{org.name}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => void onNavigateOrg(org.id, "/members")}
                        >
                          {t("accountDeleteGoMembers")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {preview.billingBlockedOrgs.length > 0 ? (
                <div role="alert" data-testid="account-delete-blocked-billing" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3.5">
                  <p className="font-medium text-destructive">{t("accountDeleteBlockedBillingTitle")}</p>
                  <p className="text-[13px] text-muted-foreground">{t("accountDeleteBlockedBillingBody")}</p>
                  <ul className="space-y-1.5">
                    {preview.billingBlockedOrgs.map((org) => (
                      <li key={org.id} className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">{org.name}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => void onNavigateOrg(org.id, "/billing")}
                        >
                          {t("accountDeleteGoBilling")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {preview.canDelete && preview.orgsToDelete.length > 0 ? (
                <div data-testid="account-delete-orgs-to-delete" className="space-y-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                  <p className="font-medium text-destructive">{t("accountDeleteOrgsToDeleteTitle")}</p>
                  <p className="text-[13px] text-muted-foreground">{t("accountDeleteOrgsToDeleteBody")}</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-[13px] text-foreground">
                    {preview.orgsToDelete.map((org) => (
                      <li key={org.id}>{org.name}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {preview.canDelete && preview.orgsToLeave.length > 0 ? (
                <div data-testid="account-delete-orgs-to-leave" className="space-y-1.5 rounded-lg border border-border bg-muted/40 p-3">
                  <p className="font-medium text-foreground">{t("accountDeleteOrgsToLeaveTitle")}</p>
                  <p className="text-[13px] text-muted-foreground">{t("accountDeleteOrgsToLeaveBody")}</p>
                  <ul className="list-disc space-y-0.5 pl-5 text-[13px] text-foreground">
                    {preview.orgsToLeave.map((org) => (
                      <li key={org.id}>{org.name}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {preview.canDelete ? (
                <>
                  <p className="text-xs text-muted-foreground">{t("accountDeleteExternalNote")}</p>

                  {preview.verificationMode === "email_otp" ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="account-delete-code" className="text-[13px] font-medium text-foreground">
                          {t("deleteVerifyCodeLabel")}
                        </label>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={sendingCode || deleting}
                          data-testid="account-delete-send-code"
                          onClick={() => void onSendCode()}
                        >
                          {sendingCode ? <Loader2 className="animate-spin" /> : null}
                          {codeSent ? t("deleteVerifyResendCode") : t("deleteVerifySendCode")}
                        </Button>
                      </div>
                      {codeSent && preview.email ? (
                        <p className="text-xs text-muted-foreground">
                          {t("deleteVerifyCodeSent", { email: preview.email })}
                        </p>
                      ) : null}
                      <Input
                        id="account-delete-code"
                        data-testid="account-delete-code"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder={t("deleteVerifyCodePlaceholder")}
                        value={code}
                        disabled={deleting}
                        onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                      />
                    </div>
                  ) : preview.verificationMode === "password" ? (
                    <div className="space-y-2">
                      <label htmlFor="account-delete-password" className="block text-[13px] font-medium text-foreground">
                        {t("deleteVerifyPasswordLabel")}
                      </label>
                      <Input
                        id="account-delete-password"
                        data-testid="account-delete-password"
                        type="password"
                        autoComplete="current-password"
                        placeholder={t("deleteVerifyPasswordPlaceholder")}
                        value={password}
                        disabled={deleting}
                        onChange={(event) => setPassword(event.target.value)}
                      />
                    </div>
                  ) : !preview.sessionFresh ? (
                    <p role="alert" data-testid="account-delete-whatsapp-stale" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-[13px] text-destructive">
                      {preview.verificationMode === "fresh_whatsapp_session" ? t("deleteVerifyWhatsappStale") : t("deleteVerifySessionStale")}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-[13px] text-muted-foreground">
                        {t("deleteVerifySessionFresh")}
                      </p>
                      <label htmlFor="account-delete-confirm-text" className="block text-[13px] font-medium text-foreground">
                        {t("accountDeleteConfirmInputLabel")}
                      </label>
                      <Input
                        id="account-delete-confirm-text"
                        data-testid="account-delete-confirm-text"
                        autoComplete="off"
                        value={confirmText}
                        disabled={deleting}
                        onChange={(event) => setConfirmText(event.target.value)}
                      />
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}

          {errorKey ? (
            <p role="alert" data-testid="account-delete-error" className="text-sm text-destructive">
              {t(errorKey)}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={deleting} onClick={onClose}>
              {t("cancel")}
            </Button>
            {preview?.canDelete ? (
              <Button
                type="submit"
                variant="destructive"
                data-testid="account-delete-submit"
                disabled={!readyToSubmit || deleting}
              >
                {deleting ? <Loader2 className="animate-spin" /> : null}
                {t("accountDeleteConfirmBtn")}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
