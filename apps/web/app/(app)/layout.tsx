import { Shell } from "@/components/shell";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LocaleProvider } from "@/lib/i18n";
import { resolveRequestLocale } from "@/lib/locale-server";
import type { Metadata } from "next";
import { AnalyticsIdentity } from "@/components/analytics-identity";
import { ROOT_METADATA } from "@/components/html-document";
import { RootDocument } from "@/components/root-document";
import { htmlLanguage } from "@/lib/locale";
import { billingEnabled, readCreditUsd } from "@waka/db/credits";

export const metadata: Metadata = {
  ...ROOT_METADATA,
  description: "Waka Personal Coworker Workbench. Digital coworkers, reminders, connectors, and skills.",
  robots: { index: false, follow: false },
};

/** Render auth, team and workbench routes per request so the initial locale reflects the cookie or Accept-Language. */
export default async function AppLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await resolveRequestLocale();

  return (
    <RootDocument lang={htmlLanguage(locale)} metaPixel="script">
      <LocaleProvider initialLocale={locale}>
        <AnalyticsIdentity />
        <TooltipProvider>
          <Shell billing={billingEnabled() ? { creditUsd: readCreditUsd() } : null}>{children}</Shell>
          {/* Auth, team and workbench pages share one toast outlet. */}
          <Toaster />
        </TooltipProvider>
      </LocaleProvider>
    </RootDocument>
  );
}
