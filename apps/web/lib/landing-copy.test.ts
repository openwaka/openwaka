import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { creatorFormUrl } from "@/lib/creator-form";
import { creditSteps, estimate, normalizeReach, platforms, reachSteps } from "@/components/landing/creator-program/post";
import { DEMO_APPS, SURFACES, type DemoApp, type DemoMessage, type DemoScene, type LandingCopy } from "@/components/landing/copy";
import { AUTO_TOP_UP_PACK_IDS, DEFAULT_TEAM_TIER_ID, TEAM_TIERS, TOP_UP_PACKS, type PricingCopy } from "@/components/landing/pricing-copy";
import { fillStarterOffer } from "@/components/landing/starter-offer-copy";
import type { ProductMessages } from "@/components/landing/product-copy";
import { navMenus } from "@/components/landing/product-nav";
import { APPROVAL_COPY } from "@/lib/approval-copy";
import { CHAT_UPLOAD_MAX_BYTES, CHAT_UPLOAD_MAX_FILES } from "@/lib/chat-upload-limits";
import { DOCS_LOCALES, SECURITY_PATH, SOLUTION_PAGES, solutionHref } from "@/lib/landing-path";
import { LOCALES, type Locale } from "@/lib/locale";
import { SKILL_SOLUTION_SLUGS, skillSolutionHref } from "@/lib/skill-solutions";
import en from "@/messages/en.json";
import de from "@/messages/de.json";
import ptBR from "@/messages/pt-BR.json";
import zh from "@/messages/zh.json";

/** messages/<locale>.json, which the public pages read through next-intl (components/landing/messages.ts). */
const MESSAGES: Record<Locale, typeof en> = { en, zh, "pt-BR": ptBR, de };
const byLocale = <T,>(pick: (messages: typeof en) => unknown) =>
  Object.fromEntries(LOCALES.map((locale) => [locale, pick(MESSAGES[locale])])) as Record<Locale, T>;
describe("creator program", () => {
  it("shows eligibility checks, submission requirements and credits in each locale", () => {
    for (const locale of LOCALES) {
      const copy = MESSAGES[locale].CreatorProgram;
      assert.deepEqual(shape(copy), shape(en.CreatorProgram));
      assert.equal(copy.steps.length, 3);
      assert.match(copy.deadline, /30/);
      assert.equal(Object.keys(copy.ideas.items).length, 8);
      assert.ok(Object.values(copy.ideas.items).every(({ name, title, body }) => name.trim() && title.trim() && body.trim()));
      for (const placeholder of ["{min}", "{first}", "{max}"]) {
        assert.ok(copy.questions.some(({ a }) => a.includes(placeholder)), locale + " FAQ missing " + placeholder);
      }
      assert.equal(copy.questions.length, 8);
      assert.equal(new Set(copy.questions.map(({ q }) => q)).size, copy.questions.length);
      assert.ok(copy.questions.every(({ q, a }) => q.trim() && a.trim()));
      assert.ok(copy.submit && copy.formNote.includes("Lark") && copy.closed && MESSAGES[locale].Landing.footer.creatorProgram);
      assert.ok(!("actions" in copy));
      assert.equal(copy.rewards.checks.length, 6);
      assert.ok(copy.steps[0].body.includes("#openwaka"));
      const disclosure = { en: "#ad", zh: "广告", "pt-BR": "#publi", de: "Werbung" }[locale];
      assert.ok(copy.rewards.checks.some(check => check.includes(disclosure)), locale);
      for (const name of platforms) {
        const guide = copy.rewards.byPlatform[name];
        assert.ok(guide.proof.trim());
        assert.equal(guide.post.match(/#openwaka\b/g)?.length, 1, locale + " " + name);
        const handle = name === "Instagram" ? "@open.waka" : "@openwaka";
        assert.deepEqual(guide.post.match(/@[\w.]+\b/g), [handle], locale + " " + name);
      }
      assert.ok(copy.rewards.next.includes("{reach}") && copy.rewards.next.includes("{credits}"));
      assert.ok(!("samples" in copy) && !("examples" in copy) && !("film" in copy));
    }
  });
  it("accepts pasted thousands separators but rejects other numeric formats", () => {
    for (const locale of LOCALES) {
      const raw = new Intl.NumberFormat(locale).format(10000);
      assert.equal(estimate("YouTube", normalizeReach(raw, locale))?.credits, 32000);
      assert.equal(normalizeReach("10 000", locale), "10000");
      for (const invalid of ["-500", "0.500", "0,500", "1e3", "512.5", "1,20", "1000000000000"]) {
        assert.equal(estimate("YouTube", normalizeReach(invalid, locale)), null);
      }
    }
  });
  it("credits only the highest reached tier, including at exact thresholds", () => {
    for (const platform of platforms) {
      const levels = reachSteps[platform];
      assert.equal(levels.length, creditSteps.length);
      assert.equal(levels[0], reachSteps.YouTube[0]);
      for (const [i, min] of levels.entries()) {
        assert.equal(estimate(platform, String(min))?.credits, creditSteps[i]);
        assert.equal(estimate(platform, String(min - 1))?.credits, creditSteps[i - 1] ?? 0);
        assert.equal(estimate(platform, String(min - 1))?.remaining, 1);
      }
      assert.equal(estimate(platform, "999999999999")?.remaining, 0);
      assert.equal(estimate(platform, "999999999999")?.credits, creditSteps.at(-1));
      for (const invalid of ["", "-100", "1.2", "1e9", "NaN", "1234567890123"]) assert.equal(estimate(platform, invalid), null);
    }
  });
  it("only opens a configured public form, without credentials, prefilled fields or fragments", () => {
    const url = "https://forms.example.test/share/base/shrExample";
    const form = "https://forms.example.test/share/base/form/shrExample";
    for (const valid of [url, url + "/", form, form + "/"]) assert.equal(creatorFormUrl(valid), valid);
    for (const invalid of [
      undefined, "", "not a URL", "https://forms.example.test/base/abc123", "http://forms.example.test/share/base/shrExample",
      "https://user@forms.example.test/share/base/shrExample", "https://forms.example.test/share/base/", "javascript:alert(1)",
      form + "/admin", form.replace("/form/", "/form/form/"), form.replace("/form/", "/grid/"),
      url + "?email=private", url + "#review", url + "/admin", "https://forms.example.test:8080/share/base/shrExample",
    ]) {
      assert.equal(creatorFormUrl(invalid), undefined);
    }
  });
});

const LANDING_COPY = byLocale<LandingCopy>((messages) => messages.Landing);
const PRODUCT_COPY = byLocale<ProductMessages>((messages) => messages.Product);
const PRICING_COPY = byLocale<PricingCopy>((messages) => messages.Pricing);

/**
 * Fields that drive layout or behavior rather than read as text: they stay the same in every language. Approval labels
 * follow the same localized copy as the live conversation.
 */
const STRUCTURAL = new Set(["kind", "tone", "type", "icon", "level", "color", "size", "voice", "t", "href", "emoji"]);

/** Every string in a value, with its path, for comparing the shape of the three languages. */
function strings(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => strings(item, `${path}[${index}]`));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => strings(item, path ? `${path}.${key}` : key));
  return [];
}

const shape = (value: unknown) => strings(value).map(([path]) => path);

/**
 * What a text may say about WhatsApp: it reads photos and PDFs and transcribes voice notes, and a scheduled result only
 * arrives within 24 hours of the member's last message (a WhatsApp rule; agent/lib/scheduled-delivery.ts).
 */
function assertWhatsappFacts(text: string, where: string) {
  assert.doesNotMatch(text, /doesn't open photos|not read photos|reads text and the caption|只读文字|不看图片|não lê fotos|só lê textos/i, `${where} says WhatsApp ignores files: "${text}"`);
  // A question promises nothing.
  if (where.endsWith(".q")) return;
  if (/WhatsApp/.test(text) && /schedul|定时|agendad/i.test(text)) assert.match(text, /24/, `${where} schedules on WhatsApp without the 24-hour rule: "${text}"`);
}

describe("public page messages", () => {
  it("explains pilot setup and message access in every Teams translation", () => {
    for (const locale of LOCALES) {
      const copy = MESSAGES[locale].Teams;
      assert.deepEqual(shape(copy), shape(MESSAGES.en.Teams));
      for (const [path, value] of strings(copy)) assert.ok(value.trim(), `${locale}.Teams.${path}`);
      assert.equal(copy.steps.length, 3);
      assert.match(copy.permissions.body, /mention|提及|@|mencionam|Erwähnung/i);
    }
  });

  it("offers three Slack installation steps and both Marketplace disclosures in every language", () => {
    for (const locale of LOCALES) {
      const copy = MESSAGES[locale].Slack;
      assert.deepEqual(shape(copy), shape(MESSAGES.en.Slack));
      assert.equal(copy.steps.length, 3);
      for (const [path, value] of strings(copy)) assert.ok(value.trim(), `${locale}.Slack.${path}`);
      assert.match(copy.add, /Slack/);
      assert.match(copy.accuracy, /inaccurate|有误|erros|Fehler/);
      assert.match(copy.plan, /paid Slack plan|Slack 付费套餐|plano pago do Slack|kostenpflichtiger Slack-Tarif/);
      assert.match(copy.plan, /free Slack plans|Slack 免费套餐|planos gratuitos do Slack|kostenlosen Slack-Tarifen/);
    }
    assert.equal(MESSAGES.en.Slack.plan, "A paid Slack plan is required to use Waka in Slack's AI agent container. " +
      "Direct messages, channel mentions, and threads work on free Slack plans.");
  });

  it("have the English keys, and the English values for structural fields, in every language", () => {
    const leaves = (value: unknown, path = ""): [string, unknown][] => {
      if (Array.isArray(value)) return value.flatMap((item, index) => leaves(item, `${path}[${index}]`));
      if (value && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => leaves(item, path ? `${path}.${key}` : key));
      return [[path, value]];
    };
    const english = new Map(leaves(MESSAGES.en));
    for (const locale of LOCALES) {
      const values = leaves(MESSAGES[locale]);
      assert.deepEqual(values.map(([path]) => path), [...english.keys()], `${locale} keys`);
      for (const [path, value] of values) {
        const field = path.split(".").at(-1)!.replace(/\[\d+\]$/, "");
        if (typeof value !== "string" || STRUCTURAL.has(field)) assert.equal(value, english.get(path), `${locale}.${path}`);
      }
    }
  });
});

const scenesOf = (locale: Locale, app: DemoApp): readonly DemoScene[] => LANDING_COPY[locale].demo[app].scenes;
/** A message that reports something sent or saved outside the chat: an email, or a scheduled task. */
const ACTED = /Gmail|已发出|任务已保存|Sent\.|Saved[.:]|Enviado\.|tarefa foi salva|Tarefa salva/;

describe("homepage demo copy", () => {
  it("names every chat app Waka works in on the landing page, each with its own card", () => {
    for (const locale of LOCALES) {
      const copy = LANDING_COPY[locale];
      for (const text of [copy.hero.body, MESSAGES[locale].Meta.home.description]) {
        for (const app of ["WhatsApp", "Telegram", "Slack"]) assert.match(text, new RegExp(app), `${locale}: ${text}`);
      }
      assert.deepEqual(Object.keys(copy.channels.cards), [...SURFACES]);
      assert.deepEqual([...DEMO_APPS].sort(), [...SURFACES].sort(), "the demo has a tab for every surface");
      for (const id of SURFACES) assert.notEqual(copy.channels.cards[id].demo.trim(), "", `${locale} ${id} card links to the demo`);
    }
  });

  it("gives every app two or three scenes, each with a label and a message", () => {
    for (const locale of LOCALES) {
      for (const app of DEMO_APPS) {
        const scenes = scenesOf(locale, app);
        assert.ok(scenes.length >= 2 && scenes.length <= 3, `${locale}/${app} has ${scenes.length} scenes`);
        assert.equal(new Set(scenes.map((scene) => scene.chat)).size, scenes.length, `${locale}/${app} scene names are unique`);
        for (const scene of scenes) assert.ok(scene.label.trim() && scene.messages.length > 0, `${locale}/${app}/${scene.chat}`);
      }
    }
  });

  it("draws approvals each app's own way: Slack and Telegram buttons, WhatsApp numbered options", () => {
    const style = (message: DemoMessage) => (message.kind === "waka" && message.buttons ? "buttons" : message.kind === "waka" && message.options ? "options" : null);
    const expected: Record<DemoApp, string> = { slack: "buttons", telegram: "buttons", whatsapp: "options" };
    for (const locale of LOCALES) {
      for (const app of DEMO_APPS) {
        for (const scene of scenesOf(locale, app)) {
          scene.messages.forEach((message, index) => {
            const drawn = style(message);
            if (!drawn) return;
            assert.equal(drawn, expected[app], `${locale}/${app}/${scene.chat} draws an approval as ${drawn}`);
            const labels = message.kind === "waka" ? (message.buttons ?? message.options) : [];
            const { approve, deny } = APPROVAL_COPY[locale];
            assert.deepEqual(labels, [approve, deny], `${locale}/${app}/${scene.chat} labels`);
            assert.ok(scene.messages.slice(0, index).some((m) => m.kind === "person"), `${locale}/${app}/${scene.chat}: a person asks first`);
            // On WhatsApp the person answers with an option's number.
            if (drawn === "options") assert.ok(scene.messages.slice(index + 1).some((m) => m.kind === "person" && /^\d$/.test(m.text)), `${locale}/whatsapp/${scene.chat} answers by number`);
          });
          // Nothing goes out, and no task is saved, before an approval.
          const acted = scene.messages.findIndex((message) => message.kind === "waka" && ACTED.test(message.text));
          if (acted >= 0) assert.ok(scene.messages.slice(0, acted).some((message) => style(message)), `${locale}/${app}/${scene.chat} acts before an approval`);
        }
      }
    }
  });

  it("starts each Slack thread with an @mention", () => {
    for (const locale of LOCALES) {
      for (const scene of scenesOf(locale, "slack")) {
        const [first] = scene.messages;
        assert.ok(first.kind === "person" && first.mention, `${locale}/slack/${scene.chat} starts with an @mention`);
      }
    }
  });

  it("quotes the web chat attachment limits in each localized FAQ", () => {
    const maxMB = CHAT_UPLOAD_MAX_BYTES / (1024 * 1024);
    for (const locale of LOCALES) {
      const answer = LANDING_COPY[locale].faq.items.find(({ q }) => /files|文件|arquivos|dateien/i.test(q))?.a ?? "";
      assert.ok(answer.includes(`${CHAT_UPLOAD_MAX_FILES} `), `${locale} files per message`);
      assert.ok(answer.includes(`${maxMB} MB`), `${locale} size per file`);
    }
  });

  it("describes web chat scheduling in the FAQ", () => {
    for (const locale of LOCALES) {
      const { faq } = LANDING_COPY[locale];
      const scheduleAnswer = faq.items.find(({ q }) => /scheduled tasks|定时任务|tarefas agendadas|geplante Aufgaben/i.test(q))?.a ?? "";
      assert.match(scheduleAnswer, /in Web chat|在网页聊天|no chat na web|im Web-Chat/i);
    }
  });

  it("says where WhatsApp AI chat works, that it takes files and voice notes, and gives the 24-hour rule for scheduled results", () => {
    for (const locale of LOCALES) {
      const card = LANDING_COPY[locale].channels.cards.whatsapp;
      assert.match(card.body, /Brazil|巴西|Brasil/, `${locale} WhatsApp card markets`);
      for (const [path, text] of strings([card, LANDING_COPY[locale].demo.whatsapp])) assertWhatsappFacts(text, `${locale}/whatsapp.${path}`);
    }
  });

  it("says on the Slack card who can use Waka there, without the old verified-email requirement", () => {
    for (const locale of LOCALES) {
      const copy = LANDING_COPY[locale];
      assert.match(copy.channels.cards.slack.body, /Full members|正式成员|Membros do workspace|Vollmitglieder/, `${locale} Slack card names full members`);
      for (const [path, text] of strings([copy.demo.slack, copy.channels.cards.slack, copy.faq])) {
        assert.doesNotMatch(text, /must match a verified|按已验证的邮箱对上|precisa ser o de uma conta|pelo e-mail verificado/i, `${locale}.${path}: "${text}"`);
      }
    }
  });

  it("states the scheduling limits and leaves out catalog counts it cannot back", () => {
    for (const locale of LOCALES) {
      const text = strings(LANDING_COPY[locale]).map(([, s]) => s).join("\n");
      assert.doesNotMatch(text, /\bN (分钟|minutes|minutos)|每隔 N/, `${locale} offers any interval`);
      assert.doesNotMatch(text, /1[,.]600|14 (类|categories|categorias)/, `${locale} quotes catalog counts`);
    }
  });

  it("keeps the homepage copy the same shape in every language", () => {
    for (const locale of LOCALES) {
      assert.deepEqual(shape(LANDING_COPY[locale]), shape(LANDING_COPY.en), `${locale} homepage copy`);
      for (const [path, text] of strings(LANDING_COPY[locale])) assert.notEqual(text.trim(), "", `${locale}.${path} is empty`);
      // The "show all" button names the real number of questions.
      assert.match(LANDING_COPY[locale].faq.more, new RegExp(`\\b${LANDING_COPY[locale].faq.items.length}\\b`), `${locale} FAQ count`);
    }
  });
});

describe("Product and Solutions page copy", () => {
  it("has a non-empty page for every routed Product and Solutions page, in every language", () => {
    for (const locale of LOCALES) {
      const copy = PRODUCT_COPY[locale];
      assert.deepEqual(Object.keys(copy.solutions), [...SOLUTION_PAGES], `${locale} solution pages`);
      assert.deepEqual(shape(copy), shape(PRODUCT_COPY.en), `${locale} product copy`);
      for (const [path, text] of strings(copy)) assert.notEqual(text.trim(), "", `${locale}.Product.${path} is empty`);
    }
  });

  it("keeps WhatsApp, which is not live yet, and unshipped abilities off /product, its metadata and the Product menu", () => {
    for (const locale of LOCALES) {
      const { overview, shared } = PRODUCT_COPY[locale];
      const texts = strings([overview, shared.menu.overview, shared.menu.sections, MESSAGES[locale].Meta.product]);
      for (const [path, text] of texts) {
        assert.doesNotMatch(text, /WhatsApp/, `${locale}.${path}: "${text}"`);
        // No email channel, no catalog or customer counts, no per-seat pricing claim.
        assert.doesNotMatch(text, /\bby email\b|per seat|por assento|按人头|\d[\d,.]*\+/i, `${locale}.${path}: "${text}"`);
      }
      // "AI employee" catches the search term in the FAQ only; the page calls Waka an AI coworker.
      const employee = /AI employee|AI 员工|funcionária de IA|KI-Mitarbeiter/;
      assert.match(overview.faq[0].q, employee, `${locale} first FAQ question`);
      for (const [path, text] of strings({ ...overview, faq: [] })) assert.doesNotMatch(text, employee, `${locale}.overview.${path}`);
    }
  });

  it("links each solution's tasks to distinct Solutions pages that exist", () => {
    const pages = new Set<string>([...SOLUTION_PAGES.map(solutionHref), ...SKILL_SOLUTION_SLUGS.map(skillSolutionHref)]);
    for (const locale of LOCALES) {
      for (const [solution, copy] of Object.entries(PRODUCT_COPY[locale].solutions)) {
        const hrefs = copy.jobs.items.map((item) => item.href);
        assert.ok(hrefs.every((href) => pages.has(href)), `${locale}/${solution} links a page that does not exist: ${hrefs.join(", ")}`);
        assert.equal(new Set(hrefs).size, hrefs.length, `${locale}/${solution} links a page twice`);
      }
    }
  });

  it("names the WhatsApp markets and gives the 24-hour rule wherever it schedules on WhatsApp", () => {
    for (const locale of LOCALES) {
      const copy = PRODUCT_COPY[locale];
      assert.match(copy.shared.whatsappMarkets, /Brazil|巴西|Brasil/, `${locale} WhatsApp markets`);
      for (const [path, text] of strings(copy)) assertWhatsappFacts(text, `${locale}.Product.${path}`);
    }
  });

  it("lists no chat app as coming soon on the homepage", () => {
    for (const locale of LOCALES) {
      // Discord hosts the community. It is not a supported Waka chat channel.
      const copy = LANDING_COPY[locale];
      assert.match(copy.nav.joinDiscord, /Discord/);
      assert.doesNotMatch(JSON.stringify({ ...copy, nav: { ...copy.nav, joinDiscord: undefined } }), /coming soon|即将支持|em breve|Microsoft Teams|"Teams"|iMessage|Discord/i, locale);
    }
  });
});

describe("header Product menu", () => {
  it("features the product page, then its sections and Security, named in each language", () => {
    for (const locale of LOCALES) {
      const { product } = navMenus(PRODUCT_COPY[locale], locale, LANDING_COPY[locale].nav);
      assert.equal(product.overview.href, "/product");
      assert.deepEqual(product.items.map((item) => item.href), ["/product#ask", "/product#tools", "/product#memory", "/product#scheduled"]);
      for (const item of [product.overview, ...product.items, product.trust]) assert.ok(item.label.length > 0 && item.blurb.length > 0, `${locale} ${item.label}`);
      assert.equal(SECURITY_PATH, "/security");
    }
  });
});

describe("header Resources menu", () => {
  it("lists the Docs, the three homepage sections and Support, named in each language", () => {
    for (const locale of LOCALES) {
      const { resources } = navMenus(PRODUCT_COPY[locale], locale, LANDING_COPY[locale].nav);
      assert.ok(resources.label.length > 0, locale);
      assert.equal(resources.docs.href, "/docs");
      assert.equal(resources.docs.localized, (DOCS_LOCALES as readonly Locale[]).includes(locale), locale);
      assert.deepEqual(resources.sections.map((section) => section.anchor), ["#channels", "#integrations", "#faq"]);
      assert.deepEqual(resources.sections.map((section) => section.label), [LANDING_COPY[locale].nav.channels, LANDING_COPY[locale].nav.integrations, LANDING_COPY[locale].nav.faq]);
      assert.equal(resources.support.href, "/support");
      for (const item of [resources.docs, ...resources.sections, resources.support]) assert.ok(item.label.length > 0 && item.blurb.length > 0, `${locale} ${item.label}`);
    }
  });
});

describe("Pricing page copy", () => {
  it("matches the English shape, is non-empty, and respects WhatsApp facts in every language", () => {
    assert.deepEqual(
      TEAM_TIERS.map((tier) => [tier.id, tier.priceUsd, tier.credits]),
      [["20k", 25, 20_000], ["40k", 50, 40_000], ["80k", 100, 80_000], ["200k", 250, 200_000], ["400k", 500, 400_000]],
    );
    assert.equal(DEFAULT_TEAM_TIER_ID, "40k");
    assert.equal(TOP_UP_PACKS.length, 5);
    assert.deepEqual([...AUTO_TOP_UP_PACK_IDS], ["20k", "40k", "80k", "200k"]);

    for (const locale of LOCALES) {
      const copy = PRICING_COPY[locale];
      assert.deepEqual(shape(copy), shape(PRICING_COPY.en), `${locale} pricing copy`);
      assert.equal(copy.faq.items.length, 6, `${locale} pricing FAQ count`);
      assert.notEqual(LANDING_COPY[locale].nav.pricing.trim(), "", `${locale} nav pricing label`);
      for (const [path, text] of strings(copy)) {
        assert.notEqual(text.trim(), "", `${locale}.Pricing.${path} is empty`);
        assertWhatsappFacts(text, `${locale}.Pricing.${path}`);
      }
    }
  });

  it("states the starter offer from the deployment's settings, in every language", () => {
    const hosted = { WAKA_CREDIT_USD: "0.00125" };
    const en = fillStarterOffer(PRICING_COPY.en, "en", hosted);
    assert.equal(en.plans.free.cadence, "Up to 20,000 free credits worth $25");
    assert.equal(
      en.plans.free.features[0],
      "For the first team you create: 2,000 credits to start, 8,000 more when you add Waka to Slack, 2,000 more when you link a chat app, and 8,000 more when you invite a teammate or start Team. They never expire.",
    );
    assert.match(en.hero.body, /up to 20,000 free credits/);
    assert.match(en.cta.body, /up to 20,000 credits/);
    // Placeholders the page fills itself stay in place.
    assert.equal(en.plans.team.creditsPerMonth, PRICING_COPY.en.plans.team.creditsPerMonth);

    // A changed amount or a stage turned off changes the page; the stage that is off is not listed.
    const changed = fillStarterOffer(PRICING_COPY.en, "en", { ...hosted, WAKA_STARTER_SLACK_USD: "20", WAKA_STARTER_CHAT_APP_USD: "0" });
    assert.equal(changed.plans.free.cadence, "Up to 26,000 free credits worth $32.50");
    assert.equal(
      changed.plans.free.features[0],
      "For the first team you create: 2,000 credits to start, 16,000 more when you add Waka to Slack, and 8,000 more when you invite a teammate or start Team. They never expire.",
    );

    const filled = {
      zh: ["最多 20,000 积分，价值 25 美元", "注册即得 2,000 积分、接入 Slack 再得 8,000 积分"],
      "pt-BR": ["Até 20.000 créditos grátis, equivalentes a US$ 25", "2.000 créditos para começar, mais 8.000 ao adicionar o Waka ao Slack"],
      de: ["Bis zu 20.000 kostenlose Credits im Wert von 25 $", "2.000 Credits zum Start, 8.000 weitere, wenn Sie Waka zu Slack hinzufügen"],
    } as const;
    for (const [locale, [cadence, steps]] of Object.entries(filled) as [Locale, readonly [string, string]][]) {
      const copy = fillStarterOffer(PRICING_COPY[locale], locale, hosted);
      assert.equal(copy.plans.free.cadence, cadence, `${locale} cadence`);
      assert.ok(copy.plans.free.features[0].includes(steps), `${locale} steps: ${copy.plans.free.features[0]}`);
    }
    for (const locale of LOCALES) {
      for (const [path, text] of strings(fillStarterOffer(PRICING_COPY[locale], locale, hosted))) {
        assert.doesNotMatch(text, /\{free\w*\}/, `${locale}.Pricing.${path} keeps a starter placeholder`);
      }
    }
  });
});
