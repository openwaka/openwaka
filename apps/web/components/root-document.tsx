import { HtmlDocument, type MetaPixelMode } from "@/components/html-document";
import type { Appearance } from "@/lib/appearance";
import "@/app/globals.css";

/**
 * The `<html>` and `<body>` every root layout renders, with the app's stylesheet. The app has several root layouts: the
 * public pages (`app/(landing)/[locale]`, whose language is in the address), the product documentation
 * (`app/(product-docs)/[locale]`, which renders HtmlDocument with its own stylesheet instead), the workbench (`app/(app)`)
 * and Docs (`app/(docs)`), plus `app/global-not-found.tsx` for addresses no route matches. Moving between them is a full
 * page load. `lang` is the first paint's language; the workbench changes it on the client when someone switches language.
 */
export function RootDocument({
  lang,
  publicDocs,
  metaPixel,
  appearance,
  children,
}: Readonly<{
  lang?: string;
  publicDocs?: boolean;
  metaPixel?: MetaPixelMode;
  appearance?: Appearance;
  children: React.ReactNode;
}>) {
  return <HtmlDocument lang={lang} publicDocs={publicDocs} metaPixel={metaPixel} appearance={appearance}>{children}</HtmlDocument>;
}
