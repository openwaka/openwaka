"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

import { useMeOrg } from "@/hooks/use-me-org";
import { decideWorkbenchGate } from "@/lib/api/workbench-gate";
import { accountLocalePlan } from "@/lib/account-locale";
import { authClient } from "@/lib/auth/client";
import { reportReturnSurface } from "@/lib/analytics/access-flow";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { CONSOLE_HOME, createTeamHref, loginHref } from "@/lib/auth/post-auth-destination";
import { browserTimeZone } from "@/lib/time-zone";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { LiveWorkbenchProvider } from "@/lib/live-workbench";
import { OrgDataScope, useWarmRoute } from "@/lib/org-data";
import { ACTIVITY_NAV_COOKIE } from "@/lib/activity";
import { GOALS_NAV_COOKIE, UNIFIED_GOALS_NAV_COOKIE } from "@/lib/goals";
import { rememberSetupDestination } from "@/lib/setup-destination";
import { openDuringSetup } from "@/lib/setup-progress";
import { PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { WorkbenchLoading } from "@/components/workbench-loading";
import { MemberPhotoProvider } from "@/components/member-photos";

type WorkbenchOrgValue = {
  orgId: string | null;
  role: string | null;
  organizations: { id: string; name: string; role: string; logo: string | null; timeZone: string | null }[];
  /** Whether this deployment accepts a new team now; see lib/auth/team-limit.ts. */
  canCreateTeam: boolean;
  /** Whether this admin still has setup's required steps to do; see lib/api/setup-required.ts. */
  setupRequired: boolean;
  /** Whether the menu shows Goals: the team has Slack or the member has a goal. The last answer until a new one arrives. */
  goals: boolean;
  /** Whether the menu shows Activity, remembered the same way. */
  activity: boolean;
  /** Whether the unified Goals page and Automations overview are enabled for this team. */
  unifiedGoals: boolean;
  pluginPreview: boolean;
  /** Whether billing is enabled on this deployment. */
  billingEnabled: boolean;
  refresh: () => void;
  phase: "loading" | "ready" | "unavailable";
  unavailableReason: string | null;
};

export const WorkbenchOrgContext = createContext<WorkbenchOrgValue>({
  orgId: null,
  role: null,
  organizations: [],
  canCreateTeam: false,
  setupRequired: false,
  goals: false,
  activity: false,
  unifiedGoals: false,
  pluginPreview: false,
  billingEnabled: false,
  refresh: () => {},
  phase: "loading",
  unavailableReason: null,
});

export function useWorkbenchOrg() {
  return useContext(WorkbenchOrgContext);
}

/** Use with warmHandlers to prefetch page data on hover via useWarmRoute in lib/org-data.tsx for non-Link targets such as row buttons. */
export function useWarm() {
  const org = useWorkbenchOrg();
  return useWarmRoute(org.orgId, org.role);
}

/**
 * Spread onto Link to prefetch the full page and warm its data cache on hover, focus or press (prefetch={true},
 * see Hover-triggered prefetch in the Next.js docs).
 * The default viewport prefetch skips the full page for dynamic workbench routes, leaving a server round trip on
 * click.
 */
export function useWarmLink(href: string) {
  const warm = useWarm();
  const [active, setActive] = useState(false);
  const run = () => {
    setActive(true);
    warm(href);
  };
  return { prefetch: active ? true : null, onMouseEnter: run, onFocus: run, onTouchStart: run };
}

/**
 * Share the team context between the shell and pages so the sidebar switcher can read memberships.
 * Load /api/me/context on shell mount after sign-in and on explicit refresh() after a team switch, creation or
 * edit. Navigating between pages reuses it.
 * OrgDataScope partitions page data by account and team and clears it when either changes.
 */
export function WorkbenchOrgProvider({ goalsHint = false, activityHint = false, unifiedGoalsHint = false, billingEnabled = false, children }: { goalsHint?: boolean; activityHint?: boolean; unifiedGoalsHint?: boolean; billingEnabled?: boolean; children: React.ReactNode }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);
  const me = useMeOrg(true, String(refreshKey));
  const ready = me.state === "ready";
  const goals = ready ? me.goals : goalsHint;
  const activity = ready ? me.activity : activityHint;
  const unifiedGoals = ready ? me.unifiedGoals : unifiedGoalsHint;
  useEffect(() => {
    // The app layout reads this on the next page load, so the menu does not move when the answer arrives.
    if (!ready) return;
    for (const [cookie, shown] of [[GOALS_NAV_COOKIE, goals], [ACTIVITY_NAV_COOKIE, activity], [UNIFIED_GOALS_NAV_COOKIE, unifiedGoals]] as const) {
      document.cookie = `${cookie}=${shown ? "1" : ""}; path=/; max-age=${shown ? 31536000 : 0}; samesite=lax`;
    }
  }, [ready, goals, activity, unifiedGoals]);
  const value: WorkbenchOrgValue = {
    orgId: ready ? me.orgId : null,
    role: ready ? me.role : null,
    organizations: ready ? me.organizations : [],
    canCreateTeam: ready && me.canCreateTeam,
    setupRequired: ready && me.setupRequired,
    goals,
    activity,
    unifiedGoals,
    pluginPreview: ready && me.pluginPreview,
    billingEnabled,
    refresh,
    phase: me.state,
    unavailableReason: me.state === "unavailable" ? me.reason : null,
  };
  const scope = ready ? `${me.userId}:${me.orgId}` : "none";
  return (
    <WorkbenchOrgContext.Provider value={value}>
      <OrgDataScope scope={scope}><MemberPhotoProvider orgId={ready ? me.orgId : null}>{children}</MemberPhotoProvider></OrgDataScope>
    </WorkbenchOrgContext.Provider>
  );
}

/**
 * The workbench always uses the organization API. Send signed-out users to /login and users without a team to
 * /onboarding/org, except from their profile. An admin with setup's required steps to do gets the setup page in place
 * of the pages they open.
 * Wait for session confirmation before rendering product lists.
 */
export function WorkbenchState({ children }: { children: React.ReactNode }) {
  const org = useWorkbenchOrg();
  const reason = org.unavailableReason ?? undefined;
  const gate = decideWorkbenchGate(org.phase, reason);
  const path = usePathname();
  const heldForSetup = gate === "ready" && org.setupRequired && path !== null && !openDuringSetup(path);
  let body = children;
  if (gate === "loading") body = <WorkbenchLoading />;
  if (gate === "signed-out") body = <SignedOutRedirect />;
  // Someone without a team can still open their profile, for example to delete the account.
  if (gate === "needs-org" && path !== "/account") body = <NeedsOrgRedirect />;
  if (gate === "error") body = <WorkbenchError reason={reason ?? "unreachable"} />;
  if (heldForSetup) body = <SetupRedirect />;

  const orgId = gate === "ready" ? org.orgId : null;
  useEffect(() => {
    if (orgId && path && path !== "/chat" && !heldForSetup) reportReturnSurface(path, orgId);
  }, [orgId, path, heldForSetup]);
  const role = gate === "ready" ? org.role : null;
  return (
    <LiveWorkbenchProvider key={orgId ?? "none"} orgId={orgId} role={role} loading={gate === "loading"} unifiedGoals={org.unifiedGoals}>
      {gate === "ready" ? <AccountDefaultsReporter /> : null}
      {body}
    </LiveWorkbenchProvider>
  );
}

/**
 * On the first workbench session, fill missing account time zone and locale from the browser and page in one
 * request. This covers provider sign-up and browsers that omit a zone. Preserve existing account settings.
 * When signed in, apply the account locale if it differs from the browser. Signed-out pages use the cookie.
 * Sync once: later language changes update the account via use-switch-locale.ts. A stale session value must not
 * undo the user's choice.
 */
function AccountDefaultsReporter() {
  const { data: session } = authClient.useSession();
  const { locale, setLocale } = useLocale();
  const done = useRef(false);
  const user = session?.user as { timeZone?: string | null; locale?: string | null } | undefined;
  useEffect(() => {
    if (!user || done.current) return;
    done.current = true;
    const plan = accountLocalePlan(user.locale, locale);
    if (plan.adopt) setLocale(plan.adopt, "account");
    const zone = user.timeZone ? null : browserTimeZone();
    const patch = { ...(zone ? { timeZone: zone } : {}), ...(plan.report ? { locale: plan.report } : {}) };
    if (Object.keys(patch).length > 0) void authClient.updateUser(patch).catch(() => undefined);
  }, [user, locale, setLocale]);
  return null;
}

function SignedOutRedirect() {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const { t } = useLocale();
  // The fallback link carries just the path if automatic navigation fails. The automatic redirect includes the full query string.
  const href = loginHref(pathname);
  const reported = useRef(false);

  useEffect(() => {
    const { pathname, search, searchParams } = new URL(window.location.href);
    if (!reported.current && pathname === "/checkout" && searchParams.get("offer")?.startsWith("promo_")) {
      reported.current = true;
      trackProductEvent("waka_offer_login_required");
    }
    router.replace(loginHref(`${pathname}${search}`));
  }, [router]);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t("signedOutRedirect")}</p>
      <Button render={<Link href={href} />} nativeButton={false}>{t("signedOutCta")}</Button>
    </div>
  );
}

function NeedsOrgRedirect() {
  const router = useRouter();
  const { t } = useLocale();

  useEffect(() => {
    const target = window.location.pathname + window.location.search;
    router.replace(target === CONSOLE_HOME ? "/onboarding/org" : createTeamHref(target));
  }, [router]);

  return <p className="text-sm text-muted-foreground">{t("needsOrgRedirect")}</p>;
}

function SetupRedirect() {
  const router = useRouter();

  useEffect(() => {
    const target = window.location.pathname + window.location.search;
    if (target !== CONSOLE_HOME) rememberSetupDestination(target);
    router.replace("/setup");
  }, [router]);

  return <WorkbenchLoading />;
}

function WorkbenchError({ reason }: { reason: string }) {
  const { t } = useLocale();
  const { refresh } = useWorkbenchOrg();
  return (
    <div className="mb-4 max-w-md space-y-3">
      <h1 className="text-xl font-semibold tracking-tight">{t("workbenchErrorTitle")}</h1>
      <PageLoadError message={t(errorCopyKey(reason))} onRetry={refresh} />
    </div>
  );
}
