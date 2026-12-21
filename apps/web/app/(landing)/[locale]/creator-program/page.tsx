import type { Metadata } from "next";
import { getMessages } from "next-intl/server";
import { CreatorPage } from "@/components/landing/creator-program/creator-page";
import { publicPageMetadata } from "@/i18n/metadata";
import { submissionUrl } from "@/lib/creator-form";
import type { Locale } from "@/lib/locale";

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const { CreatorProgram: copy } = await getMessages();
  return {
    ...publicPageMetadata({ path: "/creator-program", locale, title: copy.program, description: copy.description }),
    robots: { index: false, follow: false },
  };
}

export default async function CreatorProgramPage({ params }: Props) {
  const { locale } = await params;
  const { CreatorProgram: copy } = await getMessages();
  return <CreatorPage copy={copy} locale={locale} formUrl={submissionUrl} />;
}
