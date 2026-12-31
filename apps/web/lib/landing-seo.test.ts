import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { hreflang, localePath, publicPageMetadata } from "@/i18n/metadata";
import { listAutomationTemplates } from "@/lib/automation-templates";
import { validateDocImageBytes } from "@/lib/docs-renderer/image-meta";
import { applicationUrl, dubApplication, showPartnerProgram } from "@/lib/partner-program";
import { EXPERTS_PATH, INFO_PATHS, PLAYBOOKS_PATH, PRICING_PATH, PRODUCT_OVERVIEW, SLACK_PATH, TEAMS_PATH, TEMPLATES_PATH, SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";
import type { LandingCopy } from "@/components/landing/copy";
import { getInfoDocument, LEGAL_ADDRESS, LEGAL_ENTITY, PRIVACY_EMAIL, SUPPORT_EMAIL } from "@/components/landing/legal-content";
import type { ProductMessages } from "@/components/landing/product-copy";
import { footerColumns } from "@/components/landing/product-nav";
import { DICTIONARY } from "@/lib/i18n";
import { SLACK_BOT_SCOPES } from "@/lib/slack-app-manifest";
import { LOCALES, type Locale } from "@/lib/locale";
import { SITE_ORIGIN, siteOrigin } from "@/lib/site";
import { SKILL_SOLUTIONS, SKILL_SOLUTION_SLUGS, skillSolutionHref, skillSolutionMetaTitle } from "@/lib/skill-solutions";
import en from "@/messages/en.json";
import de from "@/messages/de.json";
import ptBR from "@/messages/pt-BR.json";
import zh from "@/messages/zh.json";

const MESSAGES: Record<Locale, typeof en> = { en, zh, "pt-BR": ptBR, de };
const PATHS = [
  "/",
  PRODUCT_OVERVIEW,
  PRICING_PATH,
  EXPERTS_PATH,
  SLACK_PATH,
  TEAMS_PATH,
  "/integrations",
  ...SOLUTION_PAGES.map(solutionHref),
  PLAYBOOKS_PATH,
  ...SKILL_SOLUTION_SLUGS.map(skillSolutionHref),
  ...INFO_PATHS,
] as const;

const TEMPLATE_PATHS = [TEMPLATES_PATH, ...listAutomationTemplates().map(item => `${TEMPLATES_PATH}/${item.id}` as const)] as const;

describe("public page addresses", () => {
  it("uses the existing partner channel by default and validates optional Dub overrides", () => {
    assert.equal(dubApplication(undefined), "https://partners.dub.co/openwaka/channel");
    const url = "https://partners.dub.co/example/apply";
    assert.equal(dubApplication(url), url);
    for (const invalid of ["", " ", "https://user@partners.dub.co/x", "blob:https://partners.dub.co/x", "https://partners.dub.co", "http://partners.dub.co/x", "https://partners.dub.co.example.org/x"]) {
      assert.equal(dubApplication(invalid), undefined);
    }
    assert.equal(showPartnerProgram, !!applicationUrl);
  });

  it("uses the configured public origin and defaults to the official site", () => {
    assert.equal(siteOrigin({}), "https://openwaka.com");
    assert.equal(siteOrigin({ BETTER_AUTH_URL: " https://self-host.example:8443/ " }), "https://self-host.example:8443");
    assert.equal(siteOrigin({ VERCEL_PROJECT_PRODUCTION_URL: "self-host.vercel.app" }), "https://self-host.vercel.app");
  });

  it("keep English unprefixed and give the other languages their own prefix", () => {
    assert.deepEqual(
      LOCALES.map((locale) => [localePath("/", locale), localePath("/solutions/agencies", locale)]),
      [["/", "/solutions/agencies"], ["/zh", "/zh/solutions/agencies"], ["/pt-br", "/pt-br/solutions/agencies"], ["/de", "/de/solutions/agencies"]],
    );
  });

  it("list every language version and x-default (English) as alternates", () => {
    assert.deepEqual(hreflang("/solutions/agencies"), {
      en: "/solutions/agencies",
      "zh-Hans": "/zh/solutions/agencies",
      "pt-BR": "/pt-br/solutions/agencies",
      de: "/de/solutions/agencies",
      "x-default": "/solutions/agencies",
    });
  });

  it("make each version its own canonical, with the same alternates", () => {
    for (const path of [...PATHS, ...TEMPLATE_PATHS]) {
      for (const locale of LOCALES) {
        const metadata = publicPageMetadata({ path, locale, title: "t", description: "d" });
        assert.equal(metadata.alternates?.canonical, localePath(path, locale));
        assert.deepEqual(metadata.alternates?.languages, hreflang(path));
        assert.equal(metadata.openGraph?.url, localePath(path, locale));
      }
    }
  });
});

describe("share cards", () => {
  it("publishes a readable, localized large image for each card on both networks", () => {
    for (const path of [...PATHS, "/docs"] as const) {
      for (const locale of LOCALES) {
        const { openGraph, twitter } = publicPageMetadata({ path, locale, title: "t", description: "d" });
        const slug = path === "/" ? "/home" : path;
        const url = `/og/${locale.toLowerCase()}${slug}.jpg`;
        assert.ok(Array.isArray(openGraph?.images));
        const [image] = openGraph.images;
        assert.ok(typeof image === "object" && "alt" in image && image.alt && !image.alt.includes("\n"));
        assert.ok(!image.alt.includes("- "), `${locale}${path} alt has broken hyphen: ${image.alt}`);
        assert.deepEqual(image, { url, width: 1200, height: 630, type: "image/jpeg", alt: image.alt });
        assert.ok(twitter && "card" in twitter && twitter.card === "summary_large_image");
        assert.deepEqual(twitter.images, openGraph.images);
        const file = readFileSync(new URL(`../public${url}`, import.meta.url));
        assert.deepEqual(validateDocImageBytes(file, "jpg"), { format: "jpeg", width: image.width, height: image.height }, url);
      }
    }
  });

  it("keeps the article title with the guide cover, and honors a playbook's custom image", () => {
    const options = { locale: "zh", title: "记忆", description: "d" } as const;
    const article = publicPageMetadata({ ...options, path: "/docs/memory" });
    const docs = publicPageMetadata({ ...options, path: "/docs" });
    assert.equal(article.openGraph?.title, options.title);
    assert.deepEqual(article.openGraph?.images, docs.openGraph?.images);
    const path = "/solutions/new-playbook";
    const playbook = publicPageMetadata({ ...options, path });
    const library = publicPageMetadata({ ...options, path: "/playbooks" });
    assert.deepEqual(playbook.openGraph?.images, library.openGraph?.images);
    const ogImage = "/solutions/new-playbook/cover.png";
    const custom = publicPageMetadata({ ...options, path, ogImage });
    assert.deepEqual(custom.openGraph?.images, [{ url: ogImage, alt: options.title }]);
    assert.deepEqual(custom.twitter?.images, custom.openGraph?.images);
  });
});

describe("sitemap", () => {
  it("lists each language version once, with absolute alternates that point back at each other", () => {
    // The Docs exist in fewer languages; lib/product-docs.test.ts checks their entries.
    const entries = sitemap().filter((entry) => !/\/docs(\/|$)/.test(entry.url));
    const urls = entries.map((entry) => entry.url);
    const indexed = [...PATHS, ...TEMPLATE_PATHS].filter((path) => path !== EXPERTS_PATH || applicationUrl);
    assert.equal(new Set(urls).size, indexed.length * LOCALES.length);
    assert.equal(urls.includes(SITE_ORIGIN + EXPERTS_PATH), !!applicationUrl);
    for (const entry of entries) {
      assert.equal(new URL(entry.url).origin, SITE_ORIGIN);
      const languages = entry.alternates?.languages as Record<string, string>;
      assert.deepEqual(Object.keys(languages).sort(), ["de", "en", "pt-BR", "x-default", "zh-Hans"]);
      // Reciprocal: the entry is one of its own alternates, and every alternate has its own entry.
      assert.ok(Object.values(languages).includes(entry.url), `${entry.url} lists itself`);
      for (const href of Object.values(languages)) assert.ok(urls.includes(href), `${href} has an entry`);
    }
    for (const path of TEMPLATE_PATHS) {
      for (const locale of LOCALES) assert.ok(urls.includes(SITE_ORIGIN + localePath(path, locale)));
    }
    assert.ok(urls.includes(SITE_ORIGIN));
    assert.ok(urls.includes(`${SITE_ORIGIN}/pt-br/product`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/pt-br/solutions/b2b-lead-finder`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/zh/solutions/agencies`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/solutions/amazon-category-report`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/zh/solutions/amazon-category-report`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/pt-br/solutions/amazon-category-report`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/playbooks`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/zh/playbooks`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/pt-br/playbooks`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/pricing`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/zh/pricing`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/pt-br/pricing`));
    for (const locale of LOCALES) assert.ok(urls.includes(SITE_ORIGIN + localePath(SLACK_PATH, locale)));
    for (const locale of LOCALES) assert.ok(urls.includes(SITE_ORIGIN + localePath(TEAMS_PATH, locale)));
    assert.ok(urls.includes(`${SITE_ORIGIN}/privacy`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/terms`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/support`));
    assert.ok(urls.includes(`${SITE_ORIGIN}/zh/privacy`));
    assert.ok(!urls.some((url) => /\/landing\/|\/en(\/|$)|\/pt-BR|\/integrations\/|\/product\/|\/p(\/|$)/.test(url)), "no internal, shared-doc, or redirecting addresses");
  });
});

describe("links to public pages", () => {
  // Pages that are published on purpose with no link from another public page, each with its reason.
  const UNLINKED: ReadonlySet<string> = new Set([
    // The Teams setup guide is in the sitemap but has no footer link.
    TEAMS_PATH,
  ]);
  // A page reached from its index page, which the footer links: a template from the library, an article from the Docs.
  const DETAIL = /^\/(templates|docs)\/./;

  it("link every page in the sitemap from the footer, so none can be reached only by its address", () => {
    const pages = sitemap().map(({ url }) => url.slice(SITE_ORIGIN.length) || "/");
    for (const locale of LOCALES) {
      const { Landing, Product } = MESSAGES[locale];
      const columns = footerColumns({ landing: Landing as unknown as LandingCopy, product: Product as unknown as ProductMessages }, locale, "/");
      const linked = new Set(columns.flatMap((column) => column.links.map((link) => link.href)));
      const home = localePath("/", locale);
      // English has no prefix, so its pages are the ones under no other language's prefix.
      const others = LOCALES.map((value) => localePath("/", value)).filter((prefix) => prefix !== "/");
      const inLocale = (page: string) => (home === "/" ? !others.some((prefix) => page === prefix || page.startsWith(`${prefix}/`)) : page.startsWith(`${home}/`));
      const mine = pages.filter(inLocale);
      assert.ok(mine.length > 20, `${locale} pages in the sitemap`);
      for (const page of mine) {
        const path = home === "/" ? page : page.slice(home.length);
        if (path === "/" || DETAIL.test(path)) continue;
        if (UNLINKED.has(path)) {
          assert.ok(!linked.has(page), `${page} is linked from the footer now: remove ${path} from UNLINKED`);
          continue;
        }
        assert.ok(linked.has(page), `${page} is in the sitemap but no footer column links it: add it to footerColumns (components/landing/product-nav.ts), or name it in UNLINKED with the reason`);
      }
    }
  });
});

describe("robots.txt", () => {
  it("keeps search engines and preview bots able to read noindex on /p/ while blocking AI training bots from /p/", () => {
    const config = robots();
    assert.equal(config.sitemap, `${SITE_ORIGIN}/sitemap.xml`);
    const rules = Array.isArray(config.rules) ? config.rules : [config.rules];

    const wildcard = rules.find((rule) => rule.userAgent === "*");
    assert.ok(wildcard, "expected wildcard rule");
    assert.equal(wildcard.allow, "/");
    const wildcardDisallow = Array.isArray(wildcard.disallow) ? wildcard.disallow : [wildcard.disallow];
    assert.ok(wildcardDisallow.includes("/api/"));
    assert.ok(!wildcardDisallow.includes("/p/"), "wildcard must not disallow /p/ so search engines read X-Robots-Tag: noindex and chat unfurlers keep link previews");

    const aiRule = rules.find((rule) => Array.isArray(rule.userAgent));
    assert.ok(aiRule && Array.isArray(aiRule.userAgent), "expected explicit AI crawler rule");
    const aiDisallow = Array.isArray(aiRule.disallow) ? aiRule.disallow : [aiRule.disallow];
    assert.deepEqual(aiDisallow, ["/api/", "/p/"]);
    for (const bot of ["GPTBot", "CCBot", "ClaudeBot", "Bytespider", "Google-Extended", "PerplexityBot"]) {
      assert.ok(aiRule.userAgent.includes(bot), `expected ${bot} in AI crawler disallow rule`);
    }
    for (const preserved of ["Googlebot", "Bingbot", "Slackbot", "WhatsApp", "facebookexternalhit"]) {
      assert.ok(!aiRule.userAgent.includes(preserved), `${preserved} must not be blocked in robots.txt`);
    }
  });
});

describe("search snippets", () => {
  // Search results cut titles and descriptions by width; CJK characters are about twice as wide as Latin ones.
  const width = (text: string) => [...text].reduce((sum, char) => sum + (/[　-鿿＀-￯]/.test(char) ? 2 : 1), 0);

  it("fit a localized title and description for every page", () => {
    for (const locale of LOCALES) {
      const meta = MESSAGES[locale].Meta;
      const pages = [
        ["home", meta.home],
        ["product", meta.product.overview],
        ...Object.entries(meta.solutions).map(([page, entry]) => [`solutions/${page}`, entry] as const),
        ["playbooks", meta.playbooks],
        ["pricing", meta.pricing],
        ["slack", meta.slack],
        ["teams", meta.teams],
        ["experts", meta.experts],
        ...SKILL_SOLUTIONS.map(
          (solution) =>
            [`solutions/${solution.slug}`, { title: skillSolutionMetaTitle(solution, locale), description: solution.locales[locale].tagline }] as const,
        ),
        ...Object.entries(meta.info).map(([page, entry]) => [page, entry] as const),
      ] as const;
      for (const [name, { title, description }] of pages) {
        assert.ok(width(title) <= 60, `${locale}/${name} title is ${width(title)} wide`);
        // The pricing description names the hosted starter total (starter-offer-copy.ts fills it per deployment).
        const shown = description.replace("{freeCredits}", locale === "pt-BR" || locale === "de" ? "20.000" : "20,000");
        assert.ok(width(shown) >= 70 && width(shown) <= 165, `${locale}/${name} description is ${width(shown)} wide`);
        assert.match(title, /Setall/, `${locale}/${name} title names Setall`);
      }
    }
  });

  it("exist for every Product and Solutions page the site routes", () => {
    for (const locale of LOCALES) {
      const meta = MESSAGES[locale].Meta;
      assert.deepEqual(Object.keys(meta.product), ["overview"], `${locale} product pages`);
      assert.deepEqual(Object.keys(meta.solutions), [...SOLUTION_PAGES], `${locale} solution pages`);
    }
  });

  it("offer each language in that language", () => {
    assert.match(MESSAGES.zh.LanguageBar.action, /简体中文/);
    assert.match(MESSAGES["pt-BR"].LanguageBar.action, /português/);
    assert.match(MESSAGES.en.LanguageBar.action, /English/);
  });
});

describe("account deletion page", () => {
  it("says in every language what the app stores and the privacy policy need it to say", () => {
    const outline = getInfoDocument("delete-account", "en").sections;
    for (const locale of LOCALES) {
      const doc = getInfoDocument("delete-account", locale);
      const text = (id: string) => JSON.stringify(doc.sections.find((section) => section.id === id));
      // The same facts everywhere: a point added to one language is missing from the others until it is translated.
      assert.deepEqual(doc.sections.map(({ id, paragraphs, bullets, steps }) => [id, paragraphs?.length, bullets?.length, steps?.length]),
        outline.map(({ id, paragraphs, bullets, steps }) => [id, paragraphs?.length, bullets?.length, steps?.length]), locale);
      assert.ok(text("web").includes("openwaka.com"), locale);
      assert.match(doc.title, /Setall/, `${locale} app name`);
      assert.ok(doc.subtitle.includes(LEGAL_ENTITY) && doc.subtitle.includes("AIsa"), `${locale} company name`);
      assert.equal(doc.contactCard?.ctaHref, "/login?next=%2Faccount%23delete", locale);
      for (const fact of [SUPPORT_EMAIL, "14", "30"]) assert.ok(text("without-access").includes(fact), `${locale} without access: ${fact}`);
      for (const fact of [SUPPORT_EMAIL, "Pix", "Stripe"]) assert.ok(text("blocked").includes(fact), `${locale} blockers: ${fact}`);
      for (const fact of ["Slack", "Microsoft Teams", "PostHog", "Stripe", SUPPORT_EMAIL]) assert.ok(text("kept").includes(fact), `${locale} kept: ${fact}`);
    }
  });

  it("names the buttons as the console and the app do", () => {
    const strings = readFileSync(new URL("../../client/locales/app.yml", import.meta.url), "utf8");
    for (const locale of LOCALES) {
      const { sections } = getInfoDocument("delete-account", locale);
      const text = (id: string) => JSON.stringify(sections.find((section) => section.id === id));
      for (const key of ["navAccount", "accountDelete", "deleteVerifySendCode", "accountDeleteConfirmBtn"] as const) assert.ok(text("web").includes(DICTIONARY[locale][key]), `${locale} web: ${DICTIONARY[locale][key]}`);
      for (const key of ["navMembers", "navTeam", "navBilling"] as const) assert.ok(text("blocked").includes(DICTIONARY[locale][key]), `${locale} blockers: ${DICTIONARY[locale][key]}`);
      for (const key of ["navReminders", "navConnector", "navBots", "navAccount", "navTeam"] as const) assert.ok(text("some-data").includes(DICTIONARY[locale][key]), `${locale} some data: ${DICTIONARY[locale][key]}`);
      for (const key of ["account.delete", "account.send_code", "account.delete_now"]) {
        const label = new RegExp(`^${key.replace(".", "\\.")}:\\n(?:  .+\\n)*?  ${locale}: "(.+)"$`, "m").exec(strings)?.[1];
        assert.ok(label && text("app").includes(label), `${locale} app: ${label}`);
      }
    }
  });

  it("is linked from the support page in every language", () => {
    for (const locale of LOCALES) assert.ok(getInfoDocument("support", locale).related.some(({ href }) => href === "/delete-account"), locale);
  });
});

describe("legal and support pages", () => {
  it("keeps the existing contact emails in every language", () => {
    assert.equal(SUPPORT_EMAIL, "support@openwaka.com");
    assert.equal(PRIVACY_EMAIL, "privacy@openwaka.com");
    for (const locale of LOCALES) {
      for (const page of ["privacy", "terms", "support", "security", "delete-account"] as const) {
        assert.doesNotMatch(JSON.stringify(getInfoDocument(page, locale)), /@aisa\.one/i, `${locale}/${page} contains a legacy email address`);
      }
    }
  });

  it("matches the exact Slack bot scope set in the Privacy Policy and includes support contact in every language", () => {
    const expectedScopes = [...SLACK_BOT_SCOPES].sort();
    for (const locale of LOCALES) {
      const privacyDoc = getInfoDocument("privacy", locale);
      const slackSection = privacyDoc.sections.find((section) => section.id === "slack-data-practices");
      assert.ok(slackSection?.table, `${locale} privacy policy has a Slack scope table`);
      const listedScopes = slackSection.table.rows
        .flatMap(([cell]) => cell.split(",").map((scope) => scope.trim()).filter(Boolean))
        .sort();
      assert.deepEqual(listedScopes, expectedScopes, `${locale} privacy policy Slack scopes match SLACK_BOT_SCOPES exactly`);

      const historyRow = slackSection.table.rows.find(([cell]) => cell.includes("channels:history"));
      assert.ok(historyRow, `${locale} privacy policy has a Slack history scope row`);
      assert.match(
        historyRow[1],
        /recent messages and earlier threads|近期消息和更早的话题|mensagens recentes e tópicos anteriores/,
        `${locale} privacy policy says Setall can read recent channel messages and earlier threads`,
      );
      assert.match(historyRow[1], /1:1 DM with Setall|一对一私信|DM individual com a Setall/, `${locale} privacy policy limits private channel reads`);
      const retention = slackSection.bullets?.join("\n") ?? "";
      for (const fact of [/\b50\b/, /\b7\b/, /\b30\b/, /\b24\b/]) assert.match(retention, fact, `${locale} privacy policy states Slack cache and review retention`);

      const privacy = JSON.stringify(privacyDoc);
      const terms = JSON.stringify(getInfoDocument("terms", locale));
      const supportDoc = getInfoDocument("support", locale);
      const support = JSON.stringify(supportDoc);
      const signIn = supportDoc.sections.find(section => section.id === "install-slack")?.steps?.[0];
      assert.ok(signIn?.title.includes("openwaka.com"), `${locale} Slack setup starts on the active sign-in host`);
      const removal = supportDoc.sections.flatMap((section) => section.qa ?? [])
        .find(({ a }) => a.includes("openwaka.com/channels") && a.includes("14"));
      assert.ok(removal?.a.includes("openwaka.com/team"), locale);
      assert.doesNotMatch(support, /setall\.com\/(channels|team)/, locale);
      assert.ok(removal?.a.includes(PRIVACY_EMAIL) && !removal.a.includes(SUPPORT_EMAIL), `${locale} support sends Slack data removal to the privacy email`);
      assert.ok(privacy.includes(SUPPORT_EMAIL), `${locale} privacy policy names support email`);
      assert.ok(terms.includes(SUPPORT_EMAIL), `${locale} terms name support email`);
      assert.ok(support.includes(SUPPORT_EMAIL), `${locale} support page names support email`);
      assert.ok(privacy.includes(LEGAL_ENTITY), `${locale} privacy policy names legal entity`);
      assert.ok(privacy.includes(LEGAL_ADDRESS), `${locale} privacy policy names registered address`);
      assert.ok(!privacy.includes("AIPAY INC"), `${locale} privacy policy does not use legacy uppercase entity spelling`);
      assert.ok(terms.includes(LEGAL_ENTITY), `${locale} terms name legal entity`);
      assert.ok(!terms.includes("AIPAY INC"), `${locale} terms do not use legacy uppercase entity spelling`);
    }

    const footerSource = readFileSync(new URL("../components/landing/channel-links.tsx", import.meta.url), "utf8");
    assert.match(
      footerSource,
      /<span>\{`© \$\{LEGAL_ENTITY\} · \$\{LEGAL_ADDRESS\}`\}<\/span>/,
      "public landing footer renders the legal entity copyright and registered address",
    );
  });

  it("states in every language what Teams data Setall receives, how long it is kept and how it is deleted", () => {
    for (const locale of LOCALES) {
      const { sections } = getInfoDocument("privacy", locale);
      const bullets = (id: string) => sections.find((item) => item.id === id)!.bullets!.filter((text) => text.includes("Microsoft Teams"));
      const [account, messages] = bullets("other-channels");
      assert.match(account!, /email address|邮箱|e-mail/, `${locale} account details`);
      assert.match(messages!, /do not mention it|没有提及它|não a mencionam/, `${locale} unmentioned messages`);
      for (const fact of [/\b20\b/, /\b24\b/]) assert.match(messages!, fact, `${locale} excerpt limits`);
      assert.match(bullets("retention").join(" "), /immediately delete|立即删除|excluímos imediatamente/, `${locale} deletion`);
    }
  });

  it("has no pricing link around the privacy policy and terms, which the Teams Store links to", () => {
    for (const locale of LOCALES) {
      const { Landing, Product } = MESSAGES[locale];
      const messages = { landing: Landing as unknown as LandingCopy, product: Product as unknown as ProductMessages };
      const links = (path: "/privacy" | "/terms" | "/support") => footerColumns(messages, locale, path).flatMap((column) => column.links.map((link) => link.href));
      for (const path of ["/privacy", "/terms"] as const) assert.ok(!links(path).some((href) => href.includes("/pricing")), `${locale} ${path}`);
      assert.ok(links("/support").some((href) => href.includes("/pricing")));
    }
    const nav = readFileSync(new URL("../components/landing/landing-nav.tsx", import.meta.url), "utf8");
    assert.match(nav, /legal \? \[\] : \[\{ href: PRICING_PATH/);
    // The button says "Sign in" there instead of offering a free start.
    assert.match(nav, /legal \? copy\.signIn : applying \? applying\.copy\.short : copy\.start/);
  });

  it("states in every language how Slack data is used, who processes it and when it is deleted", () => {
    assert.equal(SLACK_BOT_SCOPES.length, 28);
    for (const locale of LOCALES) {
      const { sections } = getInfoDocument("privacy", locale);
      const section = (id: string) => sections.find((item) => item.id === id)!;
      const slack = section("slack-data-practices");
      const scope = (name: string) => slack.table!.rows.find(([cell]) => cell.includes(name))![1];
      assert.match(scope("channels:history"), /event trigger|事件触发器|gatilho de eventos/i, `${locale} event triggers`);
      assert.match(scope("channels:manage"), /admin or owner|管理员或所有者|administrador ou proprietário/, `${locale} channel creation`);
      assert.match(scope("users:read.email"), /never use Slack-sourced emails|来自 Slack 的邮箱绝不用于|Nunca usamos e-mails vindos do Slack/, `${locale} Slack emails`);

      const bullet = (start: RegExp) => slack.bullets!.find((text) => start.test(text)) ?? "";
      assert.match(bullet(/^(No model training|不用于模型训练|Sem treino)/), /any AI models|任何 AI 模型|nenhum modelo de IA/, `${locale} training`);
      const review = bullet(/^(Review drafts|外部频道的审核草稿|Rascunhos de revisão)/);
      assert.match(review, /\b24\b/);
      assert.match(review, /scheduled background cleanup|定时后台任务|limpeza agendada/, `${locale} review cleanup`);
      const cleanup = bullet(/^(Disconnect and uninstall|断开与卸载|Desconexão)/);
      const automatic = /automatically and permanently|自动永久删除|automática e permanente/;
      for (const fact of [/app_uninstalled/, /tokens_revoked/, /\b14\b/, automatic, /\/team/]) assert.match(cleanup, fact, `${locale} disconnect cleanup`);

      const providers = section("subprocessors").table!.rows;
      for (const name of ["Anthropic", "OpenAI", "Google", "Vercel AI Gateway", "PostHog", "Dub"]) {
        assert.ok(providers.some(([provider]) => provider.includes(name)), `${locale} names ${name}`);
      }
      const retention = section("retention").bullets!;
      assert.ok(retention.some((text) => automatic.test(text) && /\b14\b/.test(text)), `${locale} Slack retention`);
      assert.ok(retention.some((text) => /^(AI memory|AI 记忆|Memória de IA)/.test(text) && /\b14\b/.test(text) && text.includes("/account")), `${locale} memory retention`);
      assert.doesNotMatch(JSON.stringify(sections), /train foundation AI|训练基础大模型|modelos de IA fundamentais/, locale);
      assert.doesNotMatch(JSON.stringify(getInfoDocument("terms", locale).sections), /train foundation AI|训练基础大模型|modelos de IA fundamentais/, `${locale} terms`);

      const deletion = getInfoDocument("support", locale).sections.find(({ id }) => id === "data-and-security")!.paragraphs!.join(" ");
      assert.match(deletion, /Slack[^.。]*\b14\b|\b14\b[^.。]*Slack/, `${locale} support deletion time for Slack`);
      assert.match(deletion, /\b30\b/, `${locale} support deletion time for other records`);
    }
  });
});
