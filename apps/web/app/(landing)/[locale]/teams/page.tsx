import type { Metadata } from "next";
import { getMessages } from "next-intl/server";
import { ArrowRight, ArrowUpRight, MessagesSquare, ShieldCheck } from "lucide-react";
import { keepWords } from "@/components/landing/keep-words";
import { LANDING_FRAME, LandingPageShell } from "@/components/landing/landing-primitives";
import { getLandingMessages } from "@/components/landing/messages";
import { MUTED, PRIMARY_BUTTON } from "@/components/landing/palette";
import { localePath, publicPageMetadata } from "@/i18n/metadata";
import { docHref, PRIVACY_PATH, SUPPORT_PATH, TEAMS_PATH } from "@/lib/landing-path";
import { teamsAiNotice } from "@/lib/teams-ai";
import type { Locale } from "@/lib/locale";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = (await params).locale as Locale;
  const { Meta } = await getMessages();
  return publicPageMetadata({ path: TEAMS_PATH, locale, ...Meta.teams });
}

export default async function TeamsPage({ params }: Props) {
  const locale = (await params).locale as Locale;
  const { Teams: copy } = await getMessages();
  const { landing: { footer } } = await getLandingMessages();
  return (
    <LandingPageShell path={TEAMS_PATH} locale={locale}>
      <section aria-labelledby="teams-title" className={`${LANDING_FRAME} grid items-center gap-10 py-12 sm:py-16 lg:grid-cols-2 lg:gap-14`}>
        <div className="flex min-w-0 flex-col items-start gap-6">
          <h1 id="teams-title" className="text-[length:clamp(44px,5.45vw,88px)]! [&:lang(zh)]:text-[length:clamp(36px,4.6vw,76px)]!">
            {copy.headline} <em className="block text-[var(--blue)] [&:lang(zh)]:not-italic">{copy.accent}</em>
          </h1>
          <p className="max-w-[50ch] text-[length:clamp(17px,1.3vw,20px)] leading-[1.65] text-pretty">{copy.intro}</p>
          <p className={`max-w-[60ch] text-sm leading-relaxed break-words ${MUTED}`}>{teamsAiNotice[locale]}</p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <a href={localePath(docHref("channel-teams"), locale)} className={`${PRIMARY_BUTTON} min-h-13 px-7`}>
              {copy.guide}<ArrowRight size={18} aria-hidden />
            </a>
            <a href={localePath(SUPPORT_PATH, locale)} className="inline-flex min-h-11 items-center gap-2 font-semibold hover:underline">
              {copy.support}<ArrowUpRight size={17} aria-hidden />
            </a>
          </div>
        </div>
        <figure id="teams-example" className="min-w-0 rounded-2xl border border-[#d6d1e7] bg-[#efedf7] p-4 text-[#262337] sm:p-7">
          <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[#d6d1e7] pb-4">
            <MessagesSquare size={22} aria-hidden className="text-[#514680]" />
            <span className="font-semibold">{copy.sample.channel}</span>
            <span className="ms-auto text-xs text-[#595361]">{copy.sample.label}</span>
          </figcaption>
          <div className="ms-auto mt-5 max-w-[92%] rounded-xl rounded-tr-sm bg-[#ded9ef] p-4">
            <p className="mb-1 text-sm font-semibold">Mia</p>
            <p className="leading-relaxed"><strong className="text-[#493477]">@Setall</strong> {copy.sample.prompt}</p>
          </div>
          <div className="mt-3 max-w-[95%] rounded-xl rounded-tl-sm border border-[#d6d1e7] bg-white p-4 sm:p-5">
            <p className="mb-2 text-sm font-semibold text-[#493477]">Setall</p>
            <p className="font-semibold">{copy.sample.reply}</p>
            <ul className="mt-2 list-disc space-y-1 ps-5 leading-relaxed marker:text-[#706098]">
              {copy.sample.items.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </div>
        </figure>
      </section>
      <section aria-labelledby="teams-setup" className={`${LANDING_FRAME} border-t border-[var(--rule)] py-10 sm:py-16`}>
        <h2 id="teams-setup">{keepWords(copy.how)}</h2>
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
        <aside aria-labelledby="teams-permissions" className="paper-tint mt-10 flex items-start gap-3 rounded-xl p-5 sm:p-6">
          <ShieldCheck aria-hidden size={22} className="mt-1 shrink-0 text-[var(--blue)]" />
          <div className="max-w-[86ch]">
            <h3 id="teams-permissions" className="text-lg font-semibold">{keepWords(copy.permissions.title)}</h3>
            <p className={`mt-2 leading-[1.65] ${MUTED}`}>{copy.permissions.body}</p>
            <div className="flex flex-wrap gap-x-6 pt-3 text-[15px] font-semibold text-[var(--blue)]">
              <a className="hover:underline" href={localePath(PRIVACY_PATH, locale)}>{footer.privacy}</a>
              <a className="hover:underline" href={localePath(SUPPORT_PATH, locale)}>{footer.support}</a>
            </div>
          </div>
        </aside>
      </section>
    </LandingPageShell>
  );
}
