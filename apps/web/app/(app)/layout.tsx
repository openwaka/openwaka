import { Shell } from "@/components/shell";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LocaleProvider } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/locale-server";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { AppearanceProvider } from "@/components/appearance";
import { AnalyticsIdentity } from "@/components/analytics-identity";
import { ROOT_METADATA } from "@/components/html-document";
import { RootDocument } from "@/components/root-document";
import { ACTIVITY_NAV_COOKIE } from "@/lib/activity";
import { APPEARANCE_COOKIE, parseAppearance } from "@/lib/appearance";
import { GOALS_NAV_COOKIE, UNIFIED_GOALS_NAV_COOKIE } from "@/lib/goals";
import { htmlLanguage } from "@/lib/locale";
import { billingEnabled, readCreditUsd } from "@waka/db/credits";
import { communitySlackUrl } from "@/lib/community";

export const metadata: Metadata = {
  ...ROOT_METADATA,
  description: "Setall Personal Coworker Workbench. Digital coworkers, reminders, connectors, and skills.",
  robots: { index: false, follow: false },
};

/** Render auth, team and workbench routes per request so the initial locale reflects the cookie or Accept-Language. */
export default async function AppLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await resolveRequestLocale();
  const cookieStore = await cookies();
  const appearance = parseAppearance(cookieStore.get(APPEARANCE_COOKIE)?.value);

  return (
    <RootDocument lang={htmlLanguage(locale)} metaPixel="script" appearance={appearance}>
      <LocaleProvider initialLocale={locale}>
        <AppearanceProvider initial={appearance}>
          <AnalyticsIdentity />
          <TooltipProvider>
            <Shell communityUrl={communitySlackUrl()} billing={billingEnabled() ? { creditUsd: readCreditUsd() } : null} goalsHint={cookieStore.has(GOALS_NAV_COOKIE)} activityHint={cookieStore.has(ACTIVITY_NAV_COOKIE)} unifiedGoalsHint={cookieStore.has(UNIFIED_GOALS_NAV_COOKIE)}>{children}</Shell>
            {/* Auth, team and workbench pages share one toast outlet. */}
            <Toaster />
          </TooltipProvider>
        </AppearanceProvider>
      </LocaleProvider>
    </RootDocument>
  );
}
