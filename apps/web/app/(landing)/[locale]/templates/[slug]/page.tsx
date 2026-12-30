import { ArrowLeft, ArrowRight } from "lucide-react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { MemberTemplates, TemplateDetails } from "@/components/automation-templates";
import { LANDING_FRAME, LandingPageShell } from "@/components/landing/landing-primitives";
import { PRIMARY_BUTTON } from "@/components/landing/palette";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { resolveMeContext } from "@/lib/api/me-context";
import { loginHref } from "@/lib/auth/post-auth-destination";
import { templateCopy } from "@/lib/automation-template-copy";
import { getAutomationTemplate, localizeAutomationTemplate } from "@/lib/automation-templates";
import type { Locale } from "@/lib/locale";
import { applicationRequired } from "@/lib/early-access-config";
import { EntryLink } from "@/components/landing/entry-link";

type Props = { params: Promise<{ locale: Locale; slug: string }>; searchParams: Promise<{ install?: string }> };

function localized(slug: string, locale: Locale) {
  const template = getAutomationTemplate(slug);
  if (!template) notFound();
  return localizeAutomationTemplate(template, locale);
}

export async function generateMetadata({ params }: Props) {
  const { locale, slug } = await params;
  const item = localized(slug, locale);
  return publicPageMetadata({ path: `/templates/${slug}`, locale, title: item.title, description: item.summary });
}

async function setupOrg(next: string) {
  const { body } = await resolveMeContext(new Request("http://localhost", { headers: await headers() }));
  if ("error" in body) redirect(loginHref(next));
  if (!body.orgId) redirect(`/onboarding/org?next=${encodeURIComponent(next)}`);
  return body.orgId;
}

export default async function TemplatePage({ params, searchParams }: Props) {
  const { locale, slug } = await params;
  const item = localized(slug, locale);
  const path = `/templates/${slug}` as const;
  const next = localePath(path, locale) + "?install=1";
  const orgId = (await searchParams).install === "1" ? await setupOrg(next) : null;
  const copy = templateCopy[locale];
  return (
    <LandingPageShell path={path} locale={locale}>
      <div className={LANDING_FRAME + " py-10 sm:py-16"}>
        <div className="mx-auto max-w-3xl space-y-8">
          <a className="inline-flex items-center gap-2 text-sm font-medium hover:underline" href={localePath("/templates", locale)}>
            <ArrowLeft aria-hidden size={16} />{copy.back}
          </a>
          {orgId ? <MemberTemplates orgId={orgId} locale={locale} templateId={slug} /> : (
            <>
              <TemplateDetails item={item} locale={locale} gallery />
              {applicationRequired() ? <EntryLink placement="hero" target={next} className={PRIMARY_BUTTON + " min-h-11 px-6"}>{copy.install}<ArrowRight size={18} aria-hidden /></EntryLink>
                : <a className={PRIMARY_BUTTON + " min-h-11 px-6"} href={next}>{copy.install}<ArrowRight size={18} aria-hidden /></a>}
            </>
          )}
        </div>
      </div>
    </LandingPageShell>
  );
}
