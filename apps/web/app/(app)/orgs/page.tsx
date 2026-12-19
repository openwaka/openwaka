"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";
import { errorCopyKey } from "@/lib/error-copy";

import { AuthShell, AuthTitle, authButtonClass } from "@/components/auth-shell";
import { OrgAvatar } from "@/components/org-avatar";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/client";
import { CONSOLE_HOME, loginHref, SLACK_CREATE_TEAM_PATH, SLACK_INSTALL_PATH } from "@/lib/auth/post-auth-destination";
import { fetchMeContext } from "@/lib/api/real-client";
import { organizationPickerResult } from "@/lib/auth/org-picker";
import { useLocale, type TranslationKey } from "@/lib/i18n";

type OrgRow = { id: string; name: string; role: string; logo?: string | null };

function roleKey(role: string): TranslationKey {
  if (role === "admin") return "orgsRoleAdmin";
  return "orgsRoleMember";
}

export default function OrganizationPickerPage() {
  const { t } = useLocale();
  const router = useRouter();
  const installSlack = useSearchParams().get("next") === SLACK_INSTALL_PATH;
  const login = installSlack ? loginHref(SLACK_INSTALL_PATH) : "/login";
  const onboarding = installSlack ? SLACK_CREATE_TEAM_PATH : "/onboarding/org";
  const { data: session, isPending } = authClient.useSession();
  const user = session?.user;
  const userId = user?.id;
  const [organizations, setOrganizations] = useState<OrgRow[] | null>(null);
  const [canCreateTeam, setCanCreateTeam] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (isPending) return;
    if (!userId) {
      router.replace(login);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const me = await fetchMeContext();
        if (cancelled) return;
        const outcome = organizationPickerResult(me.status, me.body.organizations);
        if (outcome.kind === "login") {
          router.replace(login);
          return;
        }
        if (outcome.kind === "error") {
          setErrorKey("loginErrorOrganizations");
          return;
        }
        if (outcome.kind === "onboarding") {
          router.replace(onboarding);
          return;
        }
        setCanCreateTeam(me.body.canCreateTeam === true);
        setOrganizations(outcome.rows);
      } catch {
        if (!cancelled) setErrorKey("loginErrorOrganizations");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt, isPending, login, onboarding, router, userId]);

  async function onPick(organizationId: string) {
    if (busyId) return;
    setBusyId(organizationId);
    const active = await authClient.organization.setActive({ organizationId });
    if (active.error) {
      setBusyId(null);
      toast.error(t("accountErrorSwitch"), { description: t(errorCopyKey(active.error)) });
      return;
    }
    if (session?.session.activeOrganizationId !== organizationId) {
      trackProductEvent("waka_team_switched", { org_id: organizationId, entry_point: "picker", team_count: organizations?.length });
    }
    router.push(installSlack ? SLACK_INSTALL_PATH : CONSOLE_HOME);
    router.refresh();
  }

  if (isPending || !user || !organizations) {
    return (
      <AuthShell account={Boolean(user)}>
        {errorKey ? (
          <div className="flex flex-col gap-4">
            <p role="alert" className="text-sm text-destructive">
              {t(errorKey)}
            </p>
            <Button
              type="button"
              className={authButtonClass}
              onClick={() => {
                setErrorKey(null);
                setOrganizations(null);
                setAttempt((value) => value + 1);
              }}
            >
              {t("loginRetry")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("accountLoading")}</p>
        )}
      </AuthShell>
    );
  }

  const rowClass =
    "flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-row-hover";

  return (
    <AuthShell account>
      <div className="flex flex-col gap-7">
        <AuthTitle>{t("orgsTitle")}</AuthTitle>
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {organizations.map((org) => (
            <li key={org.id}>
              <button
                type="button"
                className={`${rowClass} disabled:opacity-60`}
                disabled={Boolean(busyId)}
                onClick={() => void onPick(org.id)}
              >
                <OrgAvatar name={org.name} logo={org.logo} className="size-8" />
                <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{org.name}</span>
                <span className="shrink-0 text-[13px] text-muted-foreground">
                  {busyId === org.id ? t("accountSwitching") : t(roleKey(org.role))}
                </span>
                <ChevronRight className="size-[18px] shrink-0 text-subtle-foreground" strokeWidth={1.7} />
              </button>
            </li>
          ))}
          {canCreateTeam ? (
            <li>
              <Link href={onboarding} className={`${rowClass} text-muted-foreground hover:text-foreground`}>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-dashed border-input">
                  <Plus className="size-4" strokeWidth={1.7} />
                </span>
                <span className="text-[15px] font-medium">{t("orgsCreate")}</span>
              </Link>
            </li>
          ) : null}
        </ul>
      </div>
    </AuthShell>
  );
}
