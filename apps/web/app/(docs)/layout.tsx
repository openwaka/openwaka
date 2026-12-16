import { headers } from "next/headers";
import type { Metadata } from "next";
import { ROOT_METADATA } from "@/components/html-document";
import { RootDocument } from "@/components/root-document";
import { DOC_ROBOTS_METADATA } from "@/lib/api/docs-api";
import { isDocsPublicHost } from "@/lib/docs-origin";
import { LocaleProvider } from "@/lib/i18n";
import { htmlLanguage } from "@/lib/locale";
import { resolveRequestLocale } from "@/lib/locale-server";

// Doc readers are private or shared by link: never indexed, and the doc URL is not sent onward as a referrer.
export const metadata: Metadata = {
  ...ROOT_METADATA,
  robots: DOC_ROBOTS_METADATA,
  referrer: "no-referrer",
};

/** Docs readers' root layout. */
export default async function Layout({ children }: { children: React.ReactNode }) {
  const locale = await resolveRequestLocale();
  return (
    <RootDocument lang={htmlLanguage(locale)} publicDocs={isDocsPublicHost(await headers())} metaPixel={false}>
      <LocaleProvider initialLocale={locale}>{children}</LocaleProvider>
    </RootDocument>
  );
}
