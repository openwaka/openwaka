import type { Metadata } from "next";
import { getMessages, getTranslations } from "next-intl/server";

import { ChannelLogo } from "@/components/brand-icons";
import { AdSignIn } from "@/components/landing/ad-sign-in";
import { EntryLink } from "@/components/landing/entry-link";
import { keepWords } from "@/components/landing/keep-words";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { loginHref, SLACK_DIRECT_INSTALL_PATH, START_PATH } from "@/lib/auth/post-auth-destination";
import { socialProviders } from "@/lib/auth/social-providers";
import { applicationRequired } from "@/lib/early-access-config";
import { AD_PAGES, adHref, PRIVACY_PATH, TERMS_PATH, type AdPageId } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import { readSlackSettings } from "@/lib/slack-config";

/**
 * Where an ad leads: one phone screen that says what Waka does every morning for this kind of company, and signs the
 * visitor in. No navigation, and nothing to read further down.
 */
export const dynamicParams = false;

export function generateStaticParams(): { page: AdPageId }[] {
  return AD_PAGES.map((page) => ({ page }));
}

type Props = { params: Promise<{ locale: string; page: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, page } = await params as { locale: Locale; page: AdPageId };
  const { Meta } = await getMessages();
  return { ...publicPageMetadata({ path: adHref(page), locale, ...Meta.ads[page] }), robots: { index: false } };
}

const AD_BUTTON = "flex h-14 items-center justify-center gap-2.5 rounded-full bg-white px-6 text-center text-lg leading-6 font-semibold text-[#111111] transition-colors hover:bg-[#F4F4F4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

/** The two eyes of the Waka mark without its circle, in the text's color. */
function Eyes({ className }: { className: string }) {
  return (
    <svg viewBox="16 24 35 15" aria-hidden className={className} fill="currentColor">
      <circle cx="23" cy="32" r="6.5" />
      <path d="M35 33.5 Q41.5 25.5 48 33.5" fill="none" stroke="currentColor" strokeWidth="5.5" strokeLinecap="round" />
    </svg>
  );
}

export default async function AdPage({ params }: Props) {
  const { locale, page } = await params as { locale: Locale; page: AdPageId };
  const [{ Ads: copy, Landing: { openConsole } }, t] = await Promise.all([getMessages(), getTranslations("Ads")]);
  const { headline, channel, result, detail, person, reply } = copy.pages[page];
  const { google, microsoft } = socialProviders();
  const legalLink = (path: typeof TERMS_PATH | typeof PRIVACY_PATH) => function LegalLink(label: React.ReactNode) {
    return <a href={localePath(path, locale)} className="font-semibold text-white hover:underline">{label}</a>;
  };
  return (
    <div className="ad-page bg-[#1029D6] text-white">
      <main className="mx-auto flex w-full max-w-[438px] flex-1 flex-col px-6 pt-6 pb-[max(24px,env(safe-area-inset-bottom))] sm:justify-center">
        <p className="flex items-center gap-2.5 text-xl font-bold">
          <Eyes className="w-9" />
          Setall
        </p>
        <h1 className="mt-6 text-[clamp(28px,9vw,36px)] leading-[1.12] font-bold tracking-[-0.03em] text-balance [&:lang(zh-Hans)]:tracking-normal">{keepWords(headline)}</h1>
        <p className="mt-3 text-[17px] leading-6 text-pretty text-white/80">{copy.body}</p>

        <figure aria-label={copy.sample} className="mt-6 rounded-[20px] bg-white/16 p-4">
          <figcaption className="flex items-center gap-2 text-sm text-white/80">
            <span className="flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-white"><ChannelLogo id="slack" className="size-3" /></span>
            <span className="min-w-0 flex-1 truncate">#{channel}</span>
            <span className="shrink-0">{copy.sample} · 8:30</span>
          </figcaption>
          <div className="mt-3 grid grid-cols-[38px_1fr] items-center gap-x-3 gap-y-3">
            <span className="flex size-[38px] items-center justify-center self-start rounded-[10px] bg-white text-[#1029D6]"><Eyes className="w-[22px]" /></span>
            <p className="min-w-0 text-base leading-6 text-white/80"><strong className="block text-lg font-semibold text-white">{result}</strong>{detail}</p>
            <span aria-hidden className="flex size-6 items-center justify-center justify-self-center rounded-[7px] bg-white/80 text-xs font-semibold text-[#1029D6]">{person[0]}</span>
            <p className="min-w-0 text-base text-white/80">{person}: <span className="text-white">{reply}</span></p>
          </div>
        </figure>

        <div className="mt-auto pt-10 sm:mt-0">
          {/* This page is prerendered, so the ways in are settled at build time. Where a new team needs an approved application, visitors apply first. */}
          {applicationRequired() ? <EntryLink placement="hero" target={START_PATH} openConsole={openConsole} arrow={false} className={AD_BUTTON} /> : <>
            <a href={readSlackSettings() ? `${SLACK_DIRECT_INSTALL_PATH}?from=start` : loginHref(START_PATH)} className={AD_BUTTON}>
              <ChannelLogo id="slack" className="size-6" />
              {copy.slack}
            </a>
            <AdSignIn next={START_PATH} providers={{ google, microsoft }} copy={{ more: copy.more, ways: copy.ways, leave: copy.leave }} />
          </>}
          <p className="mt-4 text-center text-xs leading-5 text-pretty text-white/80">
            {t.rich("legal", { terms: legalLink(TERMS_PATH), privacy: legalLink(PRIVACY_PATH) })}
          </p>
        </div>
      </main>
    </div>
  );
}
