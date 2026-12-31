import { db } from "@waka/db";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { EarlyAccessForm } from "@/components/early-access-form";
import { earlyAccessSince } from "@/lib/early-access-config";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { isLocale } from "@/lib/locale";
import { earlyAccessCopy } from "@/lib/early-access-copy";
import { applicationSourcePage } from "@/lib/early-access-form";

export const dynamic = "force-dynamic";
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!earlyAccessSince() || !isLocale(locale)) notFound();
  return { title: `${earlyAccessCopy[locale].apply} · Setall`, robots: { index: false, follow: false } };
}

export default async function ApplyPage({ params, searchParams }: {
  params: Promise<{ locale: string }>; searchParams: Promise<{ source?: string; from?: string }>;
}) {
  const since = earlyAccessSince();
  const { locale } = await params;
  if (!since || !isLocale(locale)) notFound();
  const userId = await resolveRequestUserId(new Request("http://apply.local", { headers: await headers() }));
  const user = userId ? await db.query.user.findFirst({ where: { id: userId }, columns: { createdAt: true } }) : null;
  const { source, from } = await searchParams;
  return <EarlyAccessForm locale={locale} source={source === "store" || source === "agency" || source === "saas" ? source : "direct"}
    from={applicationSourcePage.parse(typeof from === "string" ? from : "direct")} oldAccount={Boolean(user && user.createdAt < since)} />;
}
