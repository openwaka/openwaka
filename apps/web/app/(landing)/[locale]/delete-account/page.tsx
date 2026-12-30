import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { InfoDocumentView } from "@/components/landing/info-view";
import { publicPageMetadata } from "@/i18n/metadata";
import { DELETE_ACCOUNT_PATH } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";

/** Public account deletion page (no sign-in required), prerendered for every language: `/delete-account`, `/zh/delete-account`. */
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = (await params).locale as Locale;
  const t = await getTranslations("Meta.info.delete-account");
  return publicPageMetadata({ path: DELETE_ACCOUNT_PATH, locale, title: t("title"), description: t("description") });
}

export default async function DeleteAccountPage({ params }: { params: Promise<{ locale: string }> }) {
  const locale = (await params).locale as Locale;
  return <InfoDocumentView locale={locale} page="delete-account" />;
}
