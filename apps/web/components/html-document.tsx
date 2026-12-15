import type { Metadata } from "next";
import localFont from "next/font/local";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { cn } from "@/lib/utils";
import { SITE_ORIGIN } from "@/lib/site";
import { speedInsightsEnabled } from "@/lib/telemetry";

// Inter covers Latin text. Use system fonts for Chinese and skip preloading to prioritize the initial HTML on slow connections.
const inter = localFont({
  src: "./fonts/inter.woff2",
  weight: "100 900",
  variable: "--font-sans",
  preload: false,
});

/** Metadata every root layout starts from. */
export const ROOT_METADATA: Metadata = {
  metadataBase: new URL(SITE_ORIGIN),
  verification: { google: process.env.GOOGLE_SITE_VERIFICATION || undefined },
};

/**
 * Collect real-user page-load metrics with Vercel Speed Insights only when WAKA_SPEED_INSIGHTS=1.
 * Serve the script and submit reports through this site's /_vercel/speed-insights/* endpoints. The deployment
 * owner chooses whether to enable it and the sampling rate under their Vercel plan.
 */
const speedInsights = speedInsightsEnabled(process.env.WAKA_SPEED_INSIGHTS);

/**
 * The `<html>` and `<body>` of every root layout, without a stylesheet: each root layout's module brings its own
 * (components/root-document.tsx imports app/globals.css; the product documentation imports app/docs.css).
 */
export function HtmlDocument({ lang, bodyClassName, publicDocs, children }: Readonly<{ lang?: string; publicDocs?: boolean; bodyClassName?: string; children: React.ReactNode }>) {
  return (
    <html lang={lang} data-public-docs={publicDocs || undefined} suppressHydrationWarning className={cn("font-sans", inter.variable)}>
      <body className={bodyClassName}>
        {children}
        {speedInsights && !publicDocs ? <SpeedInsights /> : null}
      </body>
    </html>
  );
}
