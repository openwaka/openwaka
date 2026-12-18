import { creatorConfig } from "@/lib/api/creator-lark";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getMessages } from "next-intl/server";
import { CreatorPage } from "@/components/landing/creator-program/creator-page";
import "@/components/landing/creator-program/creator.css";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { LOCALES, type Locale } from "@/lib/locale";

type Props = { params: Promise<{ locale: Locale }> };
const path = "/creator-program";
const routes = Object.fromEntries(LOCALES.map(l => [l, localePath(path, l)])) as Record<Locale, string>;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const { CreatorProgram: c } = await getMessages({ locale });
  return {
    ...publicPageMetadata({ path, locale, title: c.program, description: c.description }),
    robots: { index: false, follow: false },
  };
}

export default async function CreatorProgramPage({ params }: Props) {
  // Keep preview and self-hosted builds out of the hosted rewards program by default.
  const configured = Boolean(creatorConfig());
  if (!configured && process.env.NODE_ENV === "production") notFound();

  const { locale } = await params;
  const { CreatorProgram: copy } = await getMessages({ locale });
  return <CreatorPage copy={copy} locale={locale} routes={routes} home={localePath("/", locale)}
    start="/chat" support={localePath("/support", locale)} demo={!configured} />;
}
