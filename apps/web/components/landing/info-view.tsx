import { Illustration } from "@/components/landing/illustration";
import Link from "next/link";
import { getMessages } from "next-intl/server";
import { HelpSearch } from "@/components/landing/help-search";
import { docGroups, docUrl, shortSummary } from "@/lib/product-docs";
import { LandingClosingCta } from "@/components/landing/landing-primitives";
import { LandingFooter } from "@/components/landing/channel-links";
import { keepWords } from "@/components/landing/keep-words";
import { LandingNav } from "@/components/landing/landing-nav";
import { AISA_CONTACT_URL, getInfoDocument, PRIVACY_EMAIL, SUPPORT_EMAIL, type InfoPageId } from "@/components/landing/legal-content";
import { getLandingMessages } from "@/components/landing/messages";
import { ACCENT, MUTED, PRIMARY_BUTTON } from "@/components/landing/palette";
import { navMenus } from "@/components/landing/product-nav";
import { localePath, type PublicPath } from "@/i18n/metadata";
import type { Locale } from "@/lib/locale";

const FRAME = "page-width";
const BODY = `text-pretty text-[15.5px] leading-[1.75] ${MUTED}`;

function pagePath(page: InfoPageId): PublicPath {
  return `/${page}`;
}

const INLINE_LINK = /(https:\/\/[^\s）)。,]+|(?:support|privacy)@openwaka\.com)/g;

function renderInlineLinks(text: string) {
  const parts = text.split(INLINE_LINK);
  if (parts.length === 1) return text;
  return parts.map((part, index) => {
    if (part === SUPPORT_EMAIL || part === PRIVACY_EMAIL) {
      return (
        <a key={index} href={`mailto:${part}`} className="font-medium text-[#1029D6] underline underline-offset-4 hover:text-[#0C20B0]">
          {part}
        </a>
      );
    }
    if (part.startsWith("https://")) {
      const clean = part.replace(/[.)]+$/, "");
      const trailing = part.slice(clean.length);
      return (
        <span key={index}>
          <a href={clean} className="font-medium text-[#1029D6] underline underline-offset-4 hover:text-[#0C20B0]">
            {clean}
          </a>
          {trailing}
        </span>
      );
    }
    return part;
  });
}

/** Shared layout for privacy, terms, security, support and account deletion, with a separate mobile contents menu. */
export async function InfoDocumentView({ locale, page }: { locale: Locale; page: InfoPageId }) {
  const { landing, product } = await getLandingMessages();
  const doc = getInfoDocument(page, locale);
  const path = pagePath(page);
  const slackNameNote = page === "privacy" || page === "support" ? (await getMessages()).Slack.nameNote : null;

  return (
    <div className="editorial min-h-svh overflow-x-clip [color-scheme:light] selection:bg-[#1029D6]/15">
      <LandingNav copy={landing} locale={locale} menus={navMenus(product, locale, landing.nav)} />

      <main className={`${FRAME} pt-12 pb-20 sm:pt-16 sm:pb-28`}>
        <header className="grid items-center gap-5 border-b border-[#dcd6c9] pb-10 md:grid-cols-[1fr_30%]">
          <div className="max-w-[780px]">
            <p className={`text-sm font-semibold ${ACCENT.text}`}>{doc.kicker}</p>
            <h1 className="mt-3 text-[36px] leading-[1.08] font-bold tracking-[-0.04em] sm:text-[52px]">{keepWords(doc.title)}</h1>
            <p className={`mt-5 text-pretty text-[17px] leading-[1.7] ${MUTED}`}>{doc.subtitle}</p>
            {slackNameNote && <p className={`mt-4 ${BODY}`}>{slackNameNote}</p>}
            {doc.updated ? <p className={`mt-4 text-xs ${MUTED}`}>{doc.updated}</p> : null}
          </div>
          <Illustration scene={page === "support" || page === "security" ? page : "legal"} eager className="mx-auto max-md:max-w-52" />
        </header>

        {page === "support" && (
          <HelpSearch
            locale={locale}
            label={landing.help.search}
            empty={landing.help.empty}
            groups={docGroups(locale).map((group) => ({
              title: group.title,
              articles: group.articles.map((article) => ({
                title: article.title,
                href: docUrl(article.id, locale),
                summary: shortSummary(article.summary),
              })),
            }))}
          />
        )}
        {doc.contactCard ? (
          <section
            aria-label={doc.contactCard.title}
            className="mt-10 grid gap-6 rounded-xl border border-[#E5E5E5] bg-[#FAFAFA] p-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-8"
          >
            <div className="flex min-w-0 flex-col gap-2">
              <h2 className="text-lg font-semibold tracking-[-0.015em]">{keepWords(doc.contactCard.title)}</h2>
              <p className={`text-sm leading-[1.65] ${MUTED}`}>{doc.contactCard.body}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-[#1029D6] underline underline-offset-4 hover:text-[#0C20B0]">
                  {doc.contactCard.emailLabel}
                </a>
                <a href={AISA_CONTACT_URL} className="text-[#5E5E5E] underline underline-offset-4 transition-colors hover:text-[#111111]">
                  aisa.one/contact
                </a>
                <span className={`text-xs ${MUTED}`}>{doc.contactCard.sla}</span>
              </div>
            </div>
            <Link href={doc.contactCard.ctaHref} className={`h-11 shrink-0 px-5 text-sm ${PRIMARY_BUTTON}`}>
              {doc.contactCard.ctaLabel}
            </Link>
          </section>
        ) : null}

        <details className="mt-8 border-y border-[#dcd6c9] py-4 lg:hidden">
          <summary className="cursor-pointer font-semibold">{doc.tocTitle}</summary>
          <nav className="mt-3 grid gap-3 text-sm text-[#142cc6]">
            {doc.sections.map((section) => <a key={section.id} href={`#${section.id}`}>{section.heading}</a>)}
          </nav>
        </details>
        <div className="mt-12 grid gap-12 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-16">
          <aside className="hidden lg:block">
            <nav aria-label={doc.tocTitle} className="sticky top-24 flex flex-col gap-2.5 border-l border-[#E5E5E5] pl-4">
              <p className={`text-xs font-semibold tracking-wide uppercase ${MUTED}`}>{doc.tocTitle}</p>
              {doc.sections.map((section) => (
                <a
                  key={section.id}
                  href={`#${section.id}`}
                  className={`text-[13.5px] leading-snug transition-colors hover:text-[#111111] ${MUTED}`}
                >
                  {section.heading}
                </a>
              ))}
            </nav>
          </aside>

          <article className="flex min-w-0 max-w-[740px] flex-col gap-12">
            {doc.sections.map((section) => (
              <section key={section.id} id={section.id} className="scroll-mt-24 flex flex-col gap-4 border-b border-[#EFEFEF] pb-10 last:border-b-0 last:pb-0">
                <h2 className="text-[22px] leading-[1.25] font-bold tracking-[-0.02em] sm:text-[26px]">{keepWords(section.heading)}</h2>

                {page === "security" && section.id === "approvals" && (
                  <div className="grid items-center gap-6 rounded-2xl bg-[#f6efdf] p-6 sm:grid-cols-[30%_1fr]">
                    <Illustration scene="approval" className="max-w-48" />
                    <div>
                      <strong>{landing.trust.title}</strong>
                      <p className="mt-2">{landing.trust.points[1]}</p>
                    </div>
                  </div>
                )}
                {section.paragraphs?.map((paragraph) => (
                  <p key={paragraph} className={BODY}>
                    {renderInlineLinks(paragraph)}
                  </p>
                ))}

                {section.steps ? (
                  <ol className="mt-2 grid gap-4">
                    {section.steps.map((step, index) => (
                      <li key={step.title} className="grid grid-cols-[28px_minmax(0,1fr)] gap-3 rounded-xl border border-[#E5E5E5] bg-white p-5">
                        <span className={`text-sm font-bold ${ACCENT.text}`}>0{index + 1}</span>
                        <div className="flex min-w-0 flex-col gap-1">
                          <h3 className="text-[15.5px] font-semibold">{keepWords(step.title)}</h3>
                          <p className={`text-[14.5px] leading-[1.65] ${MUTED}`}>{step.body}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : null}

                {section.table ? (
                  <div className="mt-1 overflow-x-auto rounded-xl border border-[#E5E5E5]">
                    <table className="w-full border-collapse text-left text-sm">
                      <thead className="border-b border-[#E5E5E5] bg-[#FAFAFA]">
                        <tr>
                          <th className="px-4 py-3 font-semibold">{section.table.headers[0]}</th>
                          <th className="px-4 py-3 font-semibold">{section.table.headers[1]}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EFEFEF]">
                        {section.table.rows.map(([left, right]) => (
                          <tr key={left} className="align-top">
                            <td className="px-4 py-3 font-mono text-[12.5px] text-[#111111]">{left}</td>
                            <td className={`px-4 py-3 leading-[1.6] ${MUTED}`}>{right}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {section.bullets ? (
                  <ul className="flex list-disc flex-col gap-2.5 pl-5">
                    {section.bullets.map((bullet) => (
                      <li key={bullet} className={BODY}>
                        {renderInlineLinks(bullet)}
                      </li>
                    ))}
                  </ul>
                ) : null}

                {section.qa ? (
                  <dl className="mt-1 flex flex-col divide-y divide-[#E5E5E5] border-y border-[#E5E5E5]">
                    {section.qa.map((item) => (
                      <div key={item.q} className="py-5">
                        <dt className="text-[15.5px] font-semibold leading-snug">{item.q}</dt>
                        <dd className={`mt-2 text-[14.5px] leading-[1.7] ${MUTED}`}>{renderInlineLinks(item.a)}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </section>
            ))}

            <nav aria-label={doc.relatedTitle} className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[#E5E5E5] pt-8 text-sm">
              <span className={`font-semibold ${MUTED}`}>{doc.relatedTitle}</span>
              {doc.related.map((item) => {
                const href = item.href === "/channels" ? item.href : localePath(item.href, locale);
                return (
                  <Link key={item.href} href={href} className="font-medium text-[#1029D6] underline-offset-4 hover:underline">
                    {item.label} →
                  </Link>
                );
              })}
            </nav>
          </article>
        </div>
      </main>

      {page === "security" && (
        <LandingClosingCta title={landing.cta.title} body={landing.cta.body} start={landing.start} openConsole={landing.openConsole} />
      )}
      <LandingFooter locale={locale} path={path} />
    </div>
  );
}
