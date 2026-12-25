"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { cn } from "cn";
import { WakaDocLineIcon } from "@/components/waka-doc-icon";
import { useActivity } from "@/hooks/use-activity";
import { goalsWaiting, useGoals } from "@/hooks/use-goals";
import { activityCount } from "@/lib/activity";
import { ArrowLeft, Building2, CalendarDays, GraduationCap, Inbox, Lock, MessageCircle, Plug, Smartphone, Target, User, Users, Wallet } from "lucide-react";
import { OrgSwitcher } from "@/components/org-switcher";
import { SETUP_HREF, SetupCard, useSetupStatus } from "@/components/setup-card";
import { SkillsSidebarContent } from "@/components/skills-sidebar";
import { SkillsWorkspaceProvider, useSkillsWorkspace } from "@/components/skills-workspace";
import { RewardToasts } from "@/components/starter-reward";
import { UserMenu } from "@/components/user-menu";
import { useWarmLink, useWorkbenchOrg, WorkbenchOrgProvider } from "@/components/workbench-state";
import { buttonVariants } from "@/components/ui/button";
import { useLocale, TranslationKey } from "@/lib/i18n";
import { WakaMark } from "@/components/waka-mark";
import { takeFirstVisit } from "@/lib/first-visit";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import { openDuringSetup } from "@/lib/setup-progress";
import { isSkillsPath } from "@/lib/use-skills";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
/** The root layout owns the single Shell. These routes provide their own layout without a sidebar. The public landing page is at /. */
function isStandaloneAuthPath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/native-sign-in" ||
    pathname === "/checkout" ||
    pathname === "/connector/callback" ||
    pathname.startsWith("/teams/upload/") ||
    pathname.startsWith("/connect-api/") ||
    pathname.startsWith("/comment-reply/") ||
    pathname.startsWith("/connect/") ||
    pathname.startsWith("/browser/") ||
    pathname === "/orgs" ||
    pathname === "/start" ||
    pathname.startsWith("/start/") ||
    pathname.startsWith("/onboarding") ||
    pathname.startsWith("/invite") ||
    pathname.startsWith("/join/")
  );
}

function standaloneTitle(pathname: string, t: (key: TranslationKey) => string): string {
  if (pathname === "/") return `${t("appName")} · ${t("landingTagline")}`;
  if (pathname === "/login") return t("loginTitle");
  if (pathname === "/native-sign-in") return `${t("nativeSignInTitle")} · ${t("appName")}`;
  if (pathname === "/checkout") return `Waka Team · ${t("navBilling")}`;
  if (pathname.startsWith("/onboarding")) return `${t("onboardingTitle")} · ${t("appName")}`;
  if (pathname === "/orgs") return `${t("orgsTitle")} · ${t("appName")}`;
  if (pathname === "/start/invite") return `${t("startInvite")} · ${t("appName")}`;
  if (pathname === "/start" || pathname.startsWith("/start/")) return `${t("startPick")} · ${t("appName")}`;
  if (pathname.startsWith("/invite") || pathname.startsWith("/join/")) return `${t("inviteTitle")} · ${t("appName")}`;
  if (pathname.startsWith("/teams/upload/")) return `${t("teamsUploadTitle")} · ${t("appName")}`;
  if (pathname.startsWith("/browser/")) return `${t("browserTitle")} · ${t("appName")}`;
  if (pathname.startsWith("/connect/") || pathname.startsWith("/connect-api/")) return `${t("connectPageTitle")} · ${t("appName")}`;
  if (pathname.startsWith("/comment-reply/")) return `${t("commentReplyPage")} · ${t("appName")}`;
  return t("loginTitle");
}

interface NavItemConfig {
  key: string;
  titleKey: TranslationKey;
  href: string;
  match: (pathname: string) => boolean;
  icon: React.ComponentType<{ className?: string }>;
}

/** Main navigation for daily work and chat app setup. */
const NAV_CONFIG: NavItemConfig[] = [
  {
    key: "chat",
    titleKey: "navChat",
    href: "/chat",
    match: (pathname: string) => pathname === "/chat",
    icon: MessageCircle,
  },
  {
    key: "activity",
    titleKey: "navActivity",
    href: "/activity",
    match: (pathname: string) => pathname === "/activity",
    icon: Inbox,
  },
  {
    key: "goals",
    titleKey: "navGoals",
    href: "/goals",
    match: (pathname: string) => pathname.startsWith("/goals"),
    icon: Target,
  },
  {
    key: "channels",
    titleKey: "navBots",
    href: "/channels",
    match: (pathname: string) => pathname.startsWith("/channels"),
    icon: Smartphone,
  },
  {
    key: "reminders",
    titleKey: "navReminders",
    href: "/reminders",
    match: (pathname: string) => pathname.startsWith("/reminders"),
    icon: CalendarDays,
  },
  {
    key: "connector",
    titleKey: "navConnector",
    href: "/connector",
    match: (pathname: string) => pathname.startsWith("/connector"),
    icon: Plug,
  },
  {
    key: "docs", titleKey: "navDocs", href: "/pages", match: (pathname: string) => pathname === "/pages" || pathname.startsWith("/p/"), icon: WakaDocLineIcon,
  },
  {
    key: "skills",
    titleKey: "navSkills",
    href: "/skills",
    match: (pathname: string) => pathname.startsWith("/skills"),
    icon: GraduationCap,
  },
];

/** Team, member, billing and profile pages use the settings navigation with Back to Waka at the top. */
const SETTINGS_NAV: NavItemConfig[] = [
  {
    key: "team",
    titleKey: "navTeam",
    href: "/team",
    match: (pathname: string) => pathname.startsWith("/team"),
    icon: Building2,
  },
  {
    key: "members",
    titleKey: "navMembers",
    href: "/members",
    match: (pathname: string) => pathname.startsWith("/members"),
    icon: Users,
  },
  {
    key: "billing",
    titleKey: "navBilling",
    href: "/billing",
    match: (pathname: string) => pathname === "/billing",
    icon: Wallet,
  },
  {
    key: "account",
    titleKey: "navAccount",
    href: "/account",
    match: (pathname: string) => pathname.startsWith("/account"),
    icon: User,
  },
];

function isSettingsPath(pathname: string): boolean {
  return SETTINGS_NAV.some((item) => item.match(pathname));
}

function SidebarNavItems({ pathname, items }: { pathname: string; items: NavItemConfig[] }) {
  return (
    <SidebarMenu>
      {items.map((item) => (
        <SidebarNavItem key={item.key} item={item} isActive={item.match(pathname)} />
      ))}
    </SidebarMenu>
  );
}

function BackToWakaLink() {
  const { t } = useLocale();
  const warm = useWarmLink(CONSOLE_HOME);
  return (
    <Link
      href={CONSOLE_HOME}
      className="flex h-10 items-center gap-2.5 border-b border-sidebar-border px-2.5 pb-1 text-sm text-sidebar-foreground hover:text-foreground"
      {...warm}
    >
      <ArrowLeft className="size-4" aria-hidden />
      {t("navBackToWaka")}
    </Link>
  );
}

/** On the pages that do a required setup step: the way on, also where the sidebar is a drawer. */
function BackToSetupLink() {
  const { t } = useLocale();
  return (
    <div className="mx-auto mb-6 max-w-[896px]">
      <Link href={SETUP_HREF} className={buttonVariants({ variant: "outline", size: "sm" })}>
        <ArrowLeft className="size-4" aria-hidden />
        {t("setupBack")}
      </Link>
    </div>
  );
}

/** How many items wait behind a menu item. Hidden at zero. */
function NavCount({ count, label, className }: { count: number; label: string; className: string }) {
  if (!count) return null;
  return <span role="img" aria-label={label} className={cn("ml-auto h-5 min-w-5 rounded-full px-1.5 text-center text-xs/5 font-medium tabular-nums", className)}>{count}</span>;
}

function ActivityCount() {
  const { t } = useLocale();
  const count = activityCount(useActivity().data);
  return <NavCount count={count} label={t("activityCount", { count })} className="bg-border text-sidebar-foreground" />;
}

/** How many goals wait for the member. Amber, like everything that waits on them. */
function GoalsCount() {
  const { t } = useLocale();
  const count = goalsWaiting(useGoals().data);
  return <NavCount count={count} label={t(count === 1 ? "goalsHeadWaitingOne" : "goalsHeadWaiting", { count })} className="bg-warning-bg text-warning" />;
}

/** The button that opens the menu on a narrow screen, with a mark while a goal waits. */
function MenuButton({ goals }: { goals: boolean }) {
  const { t } = useLocale();
  const count = goalsWaiting(useGoals(goals).data);
  return (
    <span className="relative -ml-1 flex">
      <SidebarTrigger />
      {count ? <span role="img" aria-label={t(count === 1 ? "goalsHeadWaitingOne" : "goalsHeadWaiting", { count })} className="pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full bg-warning-dot ring-2 ring-background" /> : null}
    </span>
  );
}

function SidebarNavItem({ item, isActive }: { item: NavItemConfig; isActive: boolean }) {
  const { setOpenMobile } = useSidebar();
  const { t } = useLocale();
  const { showSkillsNav } = useSkillsWorkspace();
  const { setupRequired } = useWorkbenchOrg();
  // Until setup's required steps are done, a page they open leads to setup.
  const locked = setupRequired && !openDuringSetup(item.href);
  const href = locked ? SETUP_HREF : item.href;
  const warm = useWarmLink(href);
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        render={
          <Link
            href={href}
            onClick={(event) => {
              setOpenMobile(false);
              // On a Skills page the item only brings the skills sidebar back; the page stays as it is.
              if (item.key === "skills" && isSkillsPath(window.location.pathname)) {
                event.preventDefault();
                showSkillsNav();
              }
            }}
            {...warm}
          />
        }
        isActive={isActive}
        aria-current={isActive ? "page" : undefined}
      >
        <Icon />
        <span>{t(item.titleKey)}</span>
        {item.key === "activity" && !locked ? <ActivityCount /> : null}
        {item.key === "goals" && !locked ? <GoalsCount /> : null}
        {locked ? <Lock role="img" aria-label={t("setupLocked")} className="ml-auto size-3.5! text-subtle-foreground" /> : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * `billing` is set while team billing is on: Billing joins the settings and the account menu shows the team's credits.
 * `goalsHint` and `activityHint`: whether the menu showed Goals and Activity the last time.
 */
export function Shell({ children, billing = null, goalsHint, activityHint }: { children: React.ReactNode; billing?: { creditUsd: string } | null; goalsHint?: boolean; activityHint?: boolean }) {
  // Treat a missing pathname outside the router context as an empty path so rendering can continue.
  const pathname = usePathname() ?? "";
  const { t } = useLocale();
  const standalone = isStandaloneAuthPath(pathname);

  const announceJoin = React.useEffectEvent((team: string) => toast.success(t("joinedToast", { org: team })));
  React.useEffect(() => {
    if (standalone) return;
    const visit = takeFirstVisit();
    if (visit?.kind === "joined") announceJoin(visit.team);
  }, [pathname, standalone]);

  const settings = isSettingsPath(pathname);
  const currentNav =
    [...NAV_CONFIG, ...SETTINGS_NAV].find((item) => item.match(pathname)) || NAV_CONFIG[0];

  const pageTitle = standalone
    ? standaloneTitle(pathname, t)
    : `${t(currentNav.titleKey)} · ${t("appName")}`;

  React.useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  if (standalone) {
    return (
      <>
        <title>{pageTitle}</title>
        {pathname === "/checkout" ? <WorkbenchOrgProvider>{children}</WorkbenchOrgProvider> : children}
      </>
    );
  }

  return (
    <>
      <title>{pageTitle}</title>
      <WorkbenchOrgProvider goalsHint={goalsHint} activityHint={activityHint}>
        <SkillsWorkspaceProvider>
          <ShellSidebarProvider>
            <ShellFrame pathname={pathname} settings={settings} billing={billing}>
              {children}
            </ShellFrame>
          </ShellSidebarProvider>
        </SkillsWorkspaceProvider>
      </WorkbenchOrgProvider>
    </>
  );
}

/** Use a 272px skills sidebar and the default width for main navigation. Narrow screens use the standard drawer. */
function ShellSidebarProvider({ children }: { children: React.ReactNode }) {
  const { skillsNav } = useSkillsWorkspace();
  return <SidebarProvider style={skillsNav ? ({ "--sidebar-width": "17rem" } as React.CSSProperties) : undefined}>{children}</SidebarProvider>;
}

/** On skills pages, show skills navigation in the sidebar and let the page set its own margins in the full-width content area. */
function ShellFrame({ pathname, settings, children, billing }: { pathname: string; settings: boolean; children: React.ReactNode; billing: { creditUsd: string } | null }) {
  const { t } = useLocale();
  const settingsNav = billing ? SETTINGS_NAV : SETTINGS_NAV.filter((item) => item.key !== "billing");
  const { skillsNav } = useSkillsWorkspace();
  const skillsPage = isSkillsPath(pathname);
  const goalPage = pathname === "/goals" || pathname.startsWith("/goals/");
  const { orgId, setupRequired, goals, activity } = useWorkbenchOrg();
  const mainNav = NAV_CONFIG.filter((item) => (goals || item.key !== "goals") && (activity || item.key !== "activity"));
  const setup = useSetupStatus(pathname, billing !== null);
  return (
    <>
      {/* While setup holds an admin they go back to it after each step, and it shows what the step brought. */}
      {orgId && setup.rewards && !setupRequired ? <RewardToasts orgId={orgId} rewards={setup.rewards} /> : null}
      <Sidebar collapsible="offcanvas">
        <SidebarHeader className="gap-0 px-3 pt-3.5 pb-0">
          {settings ? (
            <BackToWakaLink />
          ) : (
            <OrgSwitcher />
          )}
        </SidebarHeader>

        {skillsNav ? (
          <SidebarContent>
            {/* The skills sidebar reads ?file= from the URL and needs a Suspense boundary. */}
            <React.Suspense fallback={null}>
              <SkillsSidebarContent />
            </React.Suspense>
          </SidebarContent>
        ) : (
          <SidebarContent className="px-3">
            <SidebarGroup className="px-0 py-3.5">
              {settings ? (
                <SidebarGroupLabel className="h-auto px-2.5 pb-2 text-xs font-normal text-muted-foreground">
                  {t("navSettings")}
                </SidebarGroupLabel>
              ) : null}
              <SidebarGroupContent>
                <SidebarNavItems pathname={pathname} items={settings ? settingsNav : mainNav} />
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
        )}

        {skillsNav || settings || !setup.card ? null : <SetupCard card={setup.card} onDismiss={setup.dismiss} />}

        <SidebarFooter className="border-t border-sidebar-border px-2.5 pt-2.5 pb-3">
          <UserMenu settingsActive={settings} creditUsd={billing?.creditUsd} />
        </SidebarFooter>
      </Sidebar>

      <SidebarInset className="bg-background">
        {/* Narrow screens use a navigation button in the header to open the sidebar. A goal's page has a header of its own. */}
        {goalPage && pathname !== "/goals" ? null : <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-4 md:hidden">
          <MenuButton goals={goals} />
          <WakaMark className="size-6" />
          <span className="text-[15px] font-semibold">{t("appName")}</span>
        </header>}

        {/* SidebarInset already supplies the main landmark. A second main would be invalid nesting. */}
        {skillsPage || goalPage ? (
          <div className={skillsPage ? "w-full min-w-0 flex-1 bg-card" : "w-full min-w-0 flex-1"}>{children}</div>
        ) : (
          <div className="mx-auto w-full min-w-0 max-w-[1040px] flex-1 px-4 pt-6 pb-12 sm:px-8 md:pt-12">
            {setupRequired && pathname !== SETUP_HREF && !settings ? <BackToSetupLink /> : null}
            {children}
          </div>
        )}
      </SidebarInset>
    </>
  );
}
