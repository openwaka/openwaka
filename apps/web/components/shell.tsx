"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { cn } from "cn";
import { WakaDocLineIcon } from "@/components/waka-doc-icon";
import { useActivity } from "@/hooks/use-activity";
import { goalsWaiting, useGoals } from "@/hooks/use-goals";
import { unreadWaiting } from "@/lib/activity-feed";
import { ArrowLeft, Building2, CalendarDays, Folder, GraduationCap, Inbox, Lock, MessageCircle, Plug, Smartphone, Target, User, Users, Wallet } from "lucide-react";
import { ChatBar, ChatNavItem, LIST_END, RailChats, RecentChats } from "@/components/chat-list";
import { ChatSearch } from "@/components/chat-search";
import { ChatWorkspaceProvider, useChatWorkspace } from "@/components/chat-workspace";
import { OrgSwitcher } from "@/components/org-switcher";
import { SETUP_HREF, SetupCard, SetupEntry, useSetupStatus } from "@/components/setup-card";
import { RAIL_INSET, RailLink, useNavRows, useRail } from "@/components/sidebar-rail";
import { SkillsSidebarContent } from "@/components/skills-sidebar";
import { SkillsWorkspaceProvider, useSkillsWorkspace } from "@/components/skills-workspace";
import { RewardToasts } from "@/components/starter-reward";
import { UserMenu } from "@/components/user-menu";
import { useWarmLink, useWorkbenchOrg, WorkbenchOrgProvider } from "@/components/workbench-state";
import { buttonVariants } from "@/components/ui/button";
import { useLocale, TranslationKey } from "@/lib/i18n";
import { takeFirstVisit } from "@/lib/first-visit";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import { openDuringSetup } from "@/lib/setup-progress";
import { START_UPDATES, UPDATE_TITLE, updateHref } from "@/lib/start-updates";
import { isSkillsPath } from "@/lib/use-skills";
import { communityLabels } from "@/lib/community";
import { CommunityUrl } from "./community-url";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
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
    pathname.startsWith("/welcome/") ||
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
  if (pathname === "/checkout") return `Setall Team · ${t("navBilling")}`;
  if (pathname.startsWith("/onboarding")) return `${t("onboardingTitle")} · ${t("appName")}`;
  if (pathname === "/orgs") return `${t("orgsTitle")} · ${t("appName")}`;
  if (pathname === "/start/invite") return `${t("startInvite")} · ${t("appName")}`;
  if (pathname === "/start") return `${t("startPick")} · ${t("appName")}`;
  const update = START_UPDATES.find(({ id }) => pathname === updateHref(id));
  if (update) return `${t(UPDATE_TITLE[update.id])} · ${t("appName")}`;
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
  /** A shorter name where the full one does not fit the narrow sidebar. */
  shortKey?: TranslationKey;
  /** Where the member looks every day. A line stands below these. */
  daily?: boolean;
  href: string;
  match: (pathname: string) => boolean;
  icon: React.ComponentType<{ className?: string }>;
}

/** The main navigation, in the one order that every form of the sidebar and the search have. */
const NAV_CONFIG: NavItemConfig[] = [
  {
    key: "chat",
    titleKey: "navChat",
    daily: true,
    href: "/chat",
    match: (pathname: string) => pathname === "/chat",
    icon: MessageCircle,
  },
  {
    key: "activity",
    titleKey: "navActivity",
    daily: true,
    href: "/activity",
    match: (pathname: string) => pathname === "/activity",
    icon: Inbox,
  },
  {
    key: "goals",
    titleKey: "navGoals",
    daily: true,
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
    shortKey: "navRemindersShort",
    href: "/reminders",
    match: (pathname: string) => pathname.startsWith("/reminders"),
    icon: CalendarDays,
  },
  {
    key: "connector",
    titleKey: "navConnector",
    shortKey: "navConnectorShort",
    href: "/connector",
    match: (pathname: string) => pathname.startsWith("/connector"),
    icon: Plug,
  },
  {
    key: "docs", titleKey: "navDocs", href: "/pages", match: (pathname: string) => pathname === "/pages" || pathname.startsWith("/p/"), icon: WakaDocLineIcon,
  },
  {
    key: "files", titleKey: "navFiles", href: "/files", match: (pathname: string) => pathname === "/files", icon: Folder,
  },
  {
    key: "skills",
    titleKey: "navSkills",
    href: "/skills",
    match: (pathname: string) => pathname.startsWith("/skills"),
    icon: GraduationCap,
  },
];

/** Team, member, billing and profile pages. They take the place of the main navigation, with Back to Waka on top, or stand in a second column beside the narrow sidebar. */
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

/** The line between two parts of the navigation. */
function NavLine() {
  return <div aria-hidden data-sidebar="separator" className={cn("h-px shrink-0 bg-sidebar-border", useNavRows() ? "mx-2 my-2" : "mx-3.5 my-2.5")} />;
}

/** The main navigation, with a line between the daily pages and the others. A part whose pages are all hidden takes its line with it. */
function MainNav({ pathname, items }: { pathname: string; items: NavItemConfig[] }) {
  const parts = [items.filter(({ daily }) => daily), items.filter(({ daily }) => !daily)].filter((part) => part.length);
  return parts.map((part, index) => (
    <React.Fragment key={part[0]!.key}>
      {index ? <NavLine /> : null}
      <SidebarMenu className="gap-0.5">
        {part.map((item) => <SidebarNavItem key={item.key} item={item} isActive={item.match(pathname)} />)}
      </SidebarMenu>
    </React.Fragment>
  ));
}

export function SettingsNav({ pathname, items = SETTINGS_NAV }: { pathname: string; items?: NavItemConfig[] }) {
  const { setOpenMobile } = useSidebar();
  const { t } = useLocale();
  return (
    <SidebarMenu className="gap-0.5">
      {items.map((item) => <SettingsNavItem key={item.key} item={item} name={t(item.titleKey)} isActive={item.match(pathname)} onNavigate={() => setOpenMobile(false)} />)}
    </SidebarMenu>
  );
}

/** Where a menu item leads. Until setup's required steps are done, a page they open leads to setup. */
function useNavTarget(item: NavItemConfig) {
  const { setupRequired } = useWorkbenchOrg();
  const locked = setupRequired && !openDuringSetup(item.href);
  return { locked, href: locked ? SETUP_HREF : item.href };
}

function NavLock() {
  const { t } = useLocale();
  return <Lock role="img" aria-label={t("navLocked")} className="ml-auto size-3.5! text-subtle-foreground" />;
}

/** A row of the navigation: 36px high, 44px in the drawer. */
const ROW = "h-9 px-2 max-md:h-11";

function SettingsNavItem({ item, name, isActive, onNavigate }: { item: NavItemConfig; name: string; isActive: boolean; onNavigate(): void }) {
  const { locked, href } = useNavTarget(item);
  const warm = useWarmLink(href);
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className={ROW}
        render={<Link href={href} onClick={onNavigate} {...warm} />}
        isActive={isActive}
        aria-current={isActive ? "page" : undefined}
      >
        <Icon />
        <span>{name}</span>
        {locked ? <NavLock /> : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function BackToWakaLink() {
  const { t } = useLocale();
  const warm = useWarmLink(CONSOLE_HOME);
  return (
    <Link
      href={CONSOLE_HOME}
      className="flex h-10 cursor-default items-center gap-2.5 border-b border-sidebar-border px-2.5 pb-1 text-sm text-sidebar-foreground hover:text-foreground"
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
    <div className="mb-6">
      <Link href={SETUP_HREF} className={buttonVariants({ variant: "outline", size: "sm" })}>
        <ArrowLeft className="size-4" aria-hidden />
        {t("setupBack")}
      </Link>
    </div>
  );
}

/** How many items behind a menu item wait for the member. Hidden at zero. Amber, like everything that waits on them: blue is for news. */
function NavCount({ count, label }: { count: number; label: string }) {
  const rows = useNavRows();
  if (!count) return null;
  const place = rows ? "ml-auto h-5 min-w-5 px-1.5 text-xs/5" : "absolute top-0 left-[calc(50%+6px)] h-4 min-w-4 px-1 text-xs/4";
  return <span role="img" aria-label={label} className={cn("rounded-full bg-warning-bg text-center font-medium whitespace-nowrap text-warning tabular-nums", place)}>{count > 99 ? "99+" : count}</span>;
}

/** The waiting items the member has not opened yet. */
function ActivityCount() {
  const { t } = useLocale();
  const count = unreadWaiting(useActivity().data);
  return <NavCount count={count} label={t("activityCount", { count })} />;
}

/** How many goals wait for the member. */
function GoalsCount() {
  const { t } = useLocale();
  const count = goalsWaiting(useGoals().data);
  return <NavCount count={count} label={t(count === 1 ? "goalsHeadWaitingOne" : count > 99 ? "goalsCountOver" : "goalsHeadWaiting", { count })} />;
}

/** The button that opens the menu on a narrow screen, with a mark while a goal waits. */
function MenuButton({ goals, unifiedGoals }: { goals: boolean; unifiedGoals: boolean }) {
  const { t } = useLocale();
  const data = useGoals(goals && !unifiedGoals).data;
  const count = unifiedGoals ? 0 : goalsWaiting(data);
  return (
    <span className="relative -ml-1 flex">
      <SidebarTrigger />
      {count ? <span role="img" aria-label={t(count === 1 ? "goalsHeadWaitingOne" : "goalsHeadWaiting", { count })} className="pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full bg-warning-dot ring-2 ring-background" /> : null}
    </span>
  );
}

function SidebarNavItem({ item, isActive }: { item: NavItemConfig; isActive: boolean }) {
  const { setOpenMobile } = useSidebar();
  const rows = useNavRows();
  const { follow } = useChatWorkspace();
  const { t } = useLocale();
  const { showSkillsNav } = useSkillsWorkspace();
  const { unifiedGoals } = useWorkbenchOrg();
  const { locked, href } = useNavTarget(item);
  const warm = useWarmLink(href);
  const Icon = item.icon;
  const name = t(item.titleKey);
  if (rows && item.key === "chat" && !locked) return <ChatNavItem icon={<Icon />} name={name} row={ROW} />;
  // From another conversation back to the main chat, on the same page.
  const onNavigate = item.key === "chat" ? (event: { preventDefault(): void }) => follow(event, { fresh: false }) : undefined;
  const count = locked ? null : item.key === "activity" ? <ActivityCount /> : item.key === "goals" && !unifiedGoals ? <GoalsCount /> : null;
  if (!rows) {
    return (
      <SidebarMenuItem>
        <RailLink href={href} icon={Icon} name={name} short={item.shortKey && t(item.shortKey)} strong={item.daily} locked={locked} isActive={isActive} onNavigate={onNavigate} {...warm}>{count}</RailLink>
      </SidebarMenuItem>
    );
  }
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className={cn(ROW, locked && "text-muted-foreground")}
        render={
          <Link
            href={href}
            onClick={() => {
              setOpenMobile(false);
              // From one Skills page to another it does not reset by itself: bring the skills list back.
              if (item.key === "skills") showSkillsNav();
            }}
            {...warm}
          />
        }
        isActive={isActive}
        aria-current={isActive ? "page" : undefined}
      >
        <Icon />
        <span>{name}</span>
        {count}
        {locked ? <NavLock /> : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/**
 * `billing` is set while team billing is on: Billing joins the settings and the account menu shows the team's credits.
 * `goalsHint` and `activityHint`: whether the menu showed Goals and Activity the last time.
 */
function PageTitle({ title }: { title: string }) {
  React.useEffect(() => {
    document.title = title;
  }, [title]);
  return <title>{title}</title>;
}

export function Shell({ children, billing = null, goalsHint, activityHint, unifiedGoalsHint, communityUrl = null }: { children: React.ReactNode; billing?: { creditUsd: string } | null; goalsHint?: boolean; activityHint?: boolean; unifiedGoalsHint?: boolean; communityUrl?: string | null }) {
  // Treat a missing pathname outside the router context as an empty path so rendering can continue.
  const pathname = usePathname() ?? "";
  const { t } = useLocale();
  const rail = useRail();
  const standalone = isStandaloneAuthPath(pathname);

  const announceJoin = React.useEffectEvent((team: string) => toast.success(t("joinedToast", { org: team })));
  React.useEffect(() => {
    if (standalone) return;
    const visit = takeFirstVisit();
    if (visit?.kind === "joined") announceJoin(visit.team);
  }, [pathname, standalone]);

  const settings = isSettingsPath(pathname);
  if (standalone) {
    return (
      <>
        <PageTitle title={standaloneTitle(pathname, t)} />
        {pathname === "/checkout" ? <WorkbenchOrgProvider>{children}</WorkbenchOrgProvider> : children}
      </>
    );
  }

  return (
    <CommunityUrl value={communityUrl}><WorkbenchOrgProvider goalsHint={goalsHint} activityHint={activityHint} unifiedGoalsHint={unifiedGoalsHint} billingEnabled={billing !== null}>
        <ChatWorkspaceProvider><SkillsWorkspaceProvider>
          <SidebarProvider style={{ "--sidebar-width": rail.width } as React.CSSProperties}>
            <ShellFrame pathname={pathname} settings={settings} billing={billing} communityUrl={communityUrl}>
              {children}
            </ShellFrame>
          </SidebarProvider>
        </SkillsWorkspaceProvider></ChatWorkspaceProvider>
    </WorkbenchOrgProvider></CommunityUrl>
  );
}

/**
 * The full sidebar and the drawer hold the same rows: the main navigation with the member's conversations under it, or on the
 * settings and skills pages their list in its place, with a way back. The narrow sidebar stays the same on every page. There
 * settings and skills stand in a second column, and two items below the pages open the conversations.
 */
function ShellFrame({ pathname, settings, children, billing, communityUrl }: { pathname: string; settings: boolean; children: React.ReactNode; billing: { creditUsd: string } | null; communityUrl: string | null }) {
  const { t, locale } = useLocale();
  const { isMobile, open } = useSidebar();
  const { full } = useRail();
  const rows = isMobile || full;
  const { afterSheet } = useChatWorkspace();
  const { skillsNav: showTree, skillOverview } = useSkillsWorkspace();
  const skillsPage = isSkillsPath(pathname);
  const chatPage = pathname === "/chat";
  const goalPage = pathname === "/goals" || pathname.startsWith("/goals/");
  const { orgId, setupRequired, goals, activity, unifiedGoals, pluginPreview } = useWorkbenchOrg();
  // File, submission and built-in views keep their navigation even in the preview.
  const showSkillTree = skillsPage && !skillOverview && (pathname !== "/skills" || !pluginPreview);
  const skillsNav = showTree && showSkillTree;
  const navigation = pluginPreview ? NAV_CONFIG.map((item): NavItemConfig => item.key === "connector"
    ? { ...item, titleKey: "pluginDirectory", shortKey: "pluginDirectory" }
    : item) : NAV_CONFIG;
  const mainItems = navigation
    .filter((item) => (goals || item.key !== "goals") && (activity || item.key !== "activity") && (!unifiedGoals || item.key !== "reminders"))
    .map((item) => unifiedGoals && item.key === "goals"
      ? { ...item, match: (p: string) => p.startsWith("/goals") || p.startsWith("/reminders") }
      : item);
  const settingsItems = billing ? SETTINGS_NAV : SETTINGS_NAV.filter((item) => item.key !== "billing");
  const mainNav = <MainNav pathname={pathname} items={mainItems} />;
  const settingsNav = <SettingsNav pathname={pathname} items={settingsItems} />;
  // The skills list reads ?file= from the URL and needs a Suspense boundary.
  const skillsList = <React.Suspense fallback={null}><SkillsSidebarContent /></React.Suspense>;
  const setup = useSetupStatus(pathname, billing !== null);
  // The skills list is a search and a tree beside the page, whose own category links are the "Skills" navigation.
  const SecondColumn = settings ? "nav" : "aside";
  const RowsLandmark = skillsNav ? "aside" : "nav";
  /** Every form of the sidebar leads to the conversations. While it is closed, the bar over the chat has a button for them. */
  const listed = isMobile || open;
  // While setup holds the member, the bar is only there for its buttons.
  const chatBar = chatPage && !(setupRequired && full && open);
  /** On a phone the bar names the page. A page that is not in the menus, such as setup, has the name of the app. */
  const named = [...navigation, ...SETTINGS_NAV].find((item) => item.match(pathname));
  /** Then a page of the menus leaves out the name it begins with. `PageHeader` closes up what is empty without it. */
  const titled = !chatPage && named?.href === pathname;
  const page = cn("w-full min-w-0 flex-1", titled && "max-md:[&_h1]:sr-only");
  const userMenu = <UserMenu settingsActive={settings} creditUsd={billing?.creditUsd} />;
  const help = communityUrl ? rows
    ? <SidebarMenuButton className={cn(ROW, "text-muted-foreground")} render={<a href={communityUrl} target="_blank" rel="noreferrer" />}><MessageCircle /><span>{communityLabels[locale]}</span></SidebarMenuButton>
    : <RailLink href={communityUrl} target="_blank" rel="noreferrer" icon={MessageCircle} name={communityLabels[locale]} isActive={false} /> : null;
  return (
    <>
      <PageTitle title={t((named ?? NAV_CONFIG[0]).titleKey) + " · " + t("appName")} />
      {/* While setup holds an admin they go back to it after each step, and it shows what the step brought. */}
      {orgId && setup.rewards && !setupRequired ? <RewardToasts orgId={orgId} rewards={setup.rewards} /> : null}
      {orgId && !setupRequired ? (
        <React.Suspense fallback={null}><ChatSearch pages={[...mainItems, ...settingsItems].map(({ titleKey, href }) => ({ name: t(titleKey), href }))} /></React.Suspense>
      ) : null}
      <Sidebar collapsible="offcanvas" finalFocus={afterSheet}>
        {rows ? (
          <>
            <SidebarHeader className={cn("px-3 pb-0", isMobile || settings ? "pt-3" : "pt-1.5")}>
              {settings ? <BackToWakaLink /> : <><OrgSwitcher /><div aria-hidden className="h-px bg-sidebar-border" /></>}
            </SidebarHeader>
            <RowsLandmark aria-label={t(skillsNav ? "skillsTitle" : settings ? "navSettings" : "navLabel")} className="flex min-h-0 flex-1 flex-col">
              {skillsNav ? <SidebarContent className="[scrollbar-width:thin]">{skillsList}</SidebarContent> : (
                // The conversations scroll by themselves where there is room for a few of them. Otherwise everything scrolls together.
                <SidebarContent className={cn("px-3 pt-2.5", LIST_END)}>
                  <div className={cn("shrink-0", (settings || setupRequired) && "pb-5")}>{settings ? settingsNav : mainNav}</div>
                  {settings || setupRequired ? null : <React.Suspense fallback={null}><NavLine /><RecentChats surface="sidebar" className={cn("mt-1 shrink-0", !isMobile && "[@media(min-height:45rem)]:flex-1")} /></React.Suspense>}
                </SidebarContent>
              )}
            </RowsLandmark>
            {skillsNav || settings || !setup.card ? null : <SetupCard card={setup.card} onDismiss={setup.dismiss} />}
            <SidebarFooter className={cn("px-3 pt-2 pb-3", isMobile && "border-t border-sidebar-border")}>{help}{userMenu}</SidebarFooter>
          </>
        ) : (
          <nav aria-label={t("navLabel")} className="flex min-h-0 flex-1 flex-col">
            <SidebarHeader className={cn("pt-3 pb-2", RAIL_INSET)}><OrgSwitcher /></SidebarHeader>
            <div aria-hidden className="mx-3 h-px shrink-0 bg-sidebar-border" />
            {/* On a short screen only this part scrolls. A scrollbar that takes room narrows the items instead of covering them. */}
            <SidebarContent className={cn("scroll-py-2 gap-0.5 overflow-x-hidden py-2 [scrollbar-color:var(--input-hover)_transparent] [scrollbar-width:thin]", RAIL_INSET)}>
              {mainNav}
              {setupRequired ? null : <React.Suspense fallback={null}><NavLine /><RailChats /></React.Suspense>}
            </SidebarContent>
            <SidebarFooter className={cn("gap-0.5 border-t border-sidebar-border pt-2 pb-3", RAIL_INSET)}>
              {setup.card ? <SetupEntry card={setup.card} onDismiss={setup.dismiss} /> : null}
              {help}
              {userMenu}
            </SidebarFooter>
          </nav>
        )}
      </Sidebar>

      {!rows && open && (settings || showSkillTree) ? (
        <SecondColumn
          aria-label={t(settings ? "navSettings" : "skillsTitle")}
          className={cn("sticky top-0 hidden h-svh shrink-0 flex-col overflow-y-auto border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex", settings ? "w-50 gap-0.5 p-3" : "w-62")}
        >
          {settings ? <><div className="flex h-10 shrink-0 items-center px-2 text-md font-semibold text-foreground">{t("navSettings")}</div>{settingsNav}</> : skillsList}
        </SecondColumn>
      ) : null}

      <SidebarInset className="bg-background">
        {/* Narrow screens use a navigation button in the header to open the sidebar. A goal's page has a header of its own. */}
        {goalPage && pathname !== "/goals" ? null : chatPage ? chatBar ? (
          <React.Suspense fallback={<div className="h-12 shrink-0" />}>
            <ChatBar menu={isMobile ? <MenuButton goals={goals} unifiedGoals={unifiedGoals} /> : null} listed={listed} />
          </React.Suspense>
        ) : null : <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-4 md:hidden">
          <MenuButton goals={goals} unifiedGoals={unifiedGoals} />
          <span className="min-w-0 truncate text-md font-semibold">{t(named?.titleKey ?? "appName")}</span>
        </header>}

        {/* SidebarInset already supplies the main landmark. A second main would be invalid nesting. */}
        {skillsPage || goalPage || (chatPage && !setupRequired) ? (
          <div data-titled={titled || undefined} className={cn(page, chatBar && "[--chat-bar:3rem]")}>{children}</div>
        ) : (
          <div data-titled={titled || undefined} className={cn(page, "mx-auto max-w-[1040px] px-4 pt-6 pb-12 sm:px-8 md:pt-12", titled && "max-md:pt-4")}>
            {setupRequired && pathname !== SETUP_HREF && !settings ? <BackToSetupLink /> : null}
            {children}
          </div>
        )}
      </SidebarInset>
    </>
  );
}
