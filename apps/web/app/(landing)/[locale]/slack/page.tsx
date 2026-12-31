import type { Metadata } from "next";
import { getMessages } from "next-intl/server";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { SlackThreadStill } from "@/components/landing/demo-slack";
import { keepWords } from "@/components/landing/keep-words";
import { LANDING_FRAME, LandingPageShell } from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { MUTED, PRIMARY_BUTTON } from "@/components/landing/palette";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { loginHref, SLACK_DIRECT_INSTALL_PATH, SLACK_INSTALL_PATH } from "@/lib/auth/post-auth-destination";
import { docHref, PRIVACY_PATH, SLACK_PATH, SUPPORT_PATH } from "@/lib/landing-path";
import type { Locale } from "@/lib/locale";
import { readSlackSettings } from "@/lib/slack-config";
import { applicationRequired } from "@/lib/early-access-config";
import { EntryLink } from "@/components/landing/entry-link";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = (await params).locale as Locale;
  const { Meta } = await getMessages();
  return publicPageMetadata({ path: SLACK_PATH, locale, ...Meta.slack });
}

export default async function SlackPage({ params }: Props) {
  const locale = (await params).locale as Locale;
  const { Slack: copy } = await getMessages();
  const { landing: { demo, footer } } = await getLandingMessages();
  return (
    <LandingPageShell path={SLACK_PATH} locale={locale}>
      <section aria-labelledby="slack-title" className={`${LANDING_FRAME} grid items-center gap-10 py-10 sm:py-16 lg:grid-cols-2 lg:gap-16`}>
        <div className="flex min-w-0 flex-col items-start gap-6">
          <h1 id="slack-title" className="text-[length:clamp(44px,5.45vw,88px)]! [&:lang(zh)]:text-[length:clamp(36px,4.6vw,76px)]!">
            {copy.headline} <em className="block text-[var(--blue)] [&:lang(zh)]:not-italic">{copy.accent}</em>
          </h1>
          <p className="max-w-[52ch] text-[length:clamp(17px,1.3vw,20px)] leading-[1.65] text-pretty">{copy.intro}</p>
          <p className={`text-[15px] leading-relaxed ${MUTED}`}>{copy.nameNote}</p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            {/* This page is prerendered, so the choice is made at build time. Sign-in also resolves the target team. */}
            {applicationRequired() ? <EntryLink placement="hero" target={readSlackSettings() ? SLACK_DIRECT_INSTALL_PATH : loginHref(SLACK_INSTALL_PATH)} className={`${PRIMARY_BUTTON} min-h-13 px-7`}>
              {copy.add}<ArrowRight size={18} aria-hidden />
            </EntryLink> : <a href={readSlackSettings() ? SLACK_DIRECT_INSTALL_PATH : loginHref(SLACK_INSTALL_PATH)} className={`${PRIMARY_BUTTON} min-h-13 px-7`}>
              {copy.add}<ArrowRight size={18} aria-hidden />
            </a>}
            <a href={localePath(docHref("channel-slack"), locale)} className="inline-flex min-h-11 items-center gap-2 font-semibold hover:underline">
              {copy.help}<ArrowUpRight size={17} aria-hidden />
            </a>
          </div>
        </div>
        <SlackThreadStill locale={locale} copy={demo.slack} scene={demo.slack.scenes[2]} sample={demo.sample} />
      </section>
      <section aria-labelledby="slack-setup" className={`${LANDING_FRAME} border-t border-[var(--rule)] py-10 sm:py-16`}>
        <h2 id="slack-setup">{keepWords(copy.how)}</h2>
        <ol className="mt-8 grid gap-7 md:grid-cols-3 md:gap-[5%]">
          {copy.steps.map(({ title, body }, index) => (
            <li key={title} className="flex items-baseline gap-3">
              <span aria-hidden className="min-w-[1em] text-[32px] leading-none text-[var(--blue)] [font-family:var(--display)]">0{index + 1}</span>
              <div>
                <h3 className="text-xl font-semibold">{keepWords(title)}</h3>
                <p className={`mt-2 leading-[1.65] text-pretty ${MUTED}`}>{body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
      <div className="paper-tint">
        <div className={`${LANDING_FRAME} space-y-2 py-8 text-[15px] leading-[1.65]`}>
          <p>{copy.accuracy}</p>
          <p>{copy.plan}</p>
          <div className="flex flex-wrap gap-x-6 pt-2 font-semibold text-[var(--blue)]">
            <a className="hover:underline" href={localePath(PRIVACY_PATH, locale)}>{footer.privacy}</a>
            <a className="hover:underline" href={localePath(SUPPORT_PATH, locale)}>{footer.support}</a>
          </div>
        </div>
      </div>
    </LandingPageShell>
  );
}
