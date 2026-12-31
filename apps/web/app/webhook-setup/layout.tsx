import "@/app/globals.css";
import localFont from "next/font/local";
import { LocaleProvider } from "@/lib/i18n";
import { htmlLanguage } from "@/lib/locale";
import { resolveRequestLocale } from "@/lib/locale-server";

export const metadata = { title: "Webhook · Setall", robots: { index: false, follow: false }, referrer: "no-referrer" };
const inter = localFont({ src: "../../components/fonts/inter.woff2", weight: "100 900", variable: "--font-sans", preload: false });

// This URL carries a short-lived credential. Keep the page outside all analytics and tracking layouts.
export default async function SetupLayout({ children }: { children: React.ReactNode }) {
  const locale = await resolveRequestLocale();
  return <html lang={htmlLanguage(locale)} className={inter.variable}><body>
    <LocaleProvider initialLocale={locale}>{children}</LocaleProvider>
  </body></html>;
}
