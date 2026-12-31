import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";

import {
  AUDIENCES,
  CATEGORIES,
  SOLUTION_SCHEMA_VERSION,
  compileManagedSkills,
  compileSkillSolutions,
  parseSolutionMarkdown,
} from "../scripts/build-managed-skills.mjs";
import type { ProductMessages } from "@/components/landing/product-copy";
import { navMenus } from "@/components/landing/product-nav";
import { proxy } from "@/proxy";
import { sanitizeNextPath } from "@/lib/auth/post-auth-destination";
import { PLAYBOOKS_PATH, SOLUTION_PAGES } from "@/lib/landing-path";
import { LOCALES } from "@/lib/locale";
import { groupByPlaybookCategory, PLAYBOOK_CATEGORIES, PLAYBOOK_CATEGORY_COPY } from "@/lib/skill-categories";
import en from "@/messages/en.json";
import de from "@/messages/de.json";
import ptBR from "@/messages/pt-BR.json";
import zh from "@/messages/zh.json";
import {
  COMPILED_SOLUTION_SLUGS,
  SKILL_SOLUTIONS,
  SKILL_SOLUTION_SLUGS,
  compiledSolutionOf,
  isSkillSolutionPage,
  skillSolutionCtaHref,
  skillSolutionHref,
  skillSolutionLocalePath,
  skillSolutionMetaTitle,
  skillSolutionOf,
  skillSolutionsForAudience,
  type SkillSolution,
} from "@/lib/skill-solutions";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const amazonSolutionFile = join(repoRoot, "skills", "amazon-category-report", "solution.md");

describe("skill solutions compiler and bundle", () => {
  it("compiles skills/<slug>/solution.md into showcase and article data and excludes solution.md from managed skill packages", async () => {
    const [compiled, managed] = await Promise.all([
      compileSkillSolutions(repoRoot),
      compileManagedSkills(repoRoot),
    ]);
    assert.equal(compiled.schemaVersion, SOLUTION_SCHEMA_VERSION);
    const expectedSlugs = [
      "influencer-outreach",
      "ad-library-spy",
      "b2b-lead-finder",
      "amazon-category-report",
      "keyword-niche-research",
      "competitor-site-intel",
      "ai-visibility-check",
      "social-trend-radar",
      "demand-signal-finder",
      "voice-of-customer-miner",
      "account-tracker",
      "cn-content-research",
    ] as const;

    // Generated JSON on disk matches the fresh compile output.
    const built = await readFile(new URL("./generated/skill-solutions.json", import.meta.url), "utf8");
    assert.deepEqual(JSON.parse(built), compiled, "run node apps/web/scripts/build-managed-skills.mjs");

    const compiledSkills = compiled.skills as Record<string, SkillSolution>;

    for (const slug of expectedSlugs) {
      assert.ok(slug in compiledSkills, `compiled bundle includes ${slug}`);

      // SKILL.md package stays clean without solution.md bundled for the agent runtime.
      assert.equal("SKILL.md" in managed[slug].files, true, `${slug} has SKILL.md`);
      assert.equal("solution.md" in managed[slug].files, false, `${slug} excludes solution.md`);

      const entry = compiledSkills[slug]!;
      assert.equal(entry.setup, "aisa", `${slug}.setup`);
      assert.ok(entry.audiences.length >= 1, `${slug}.audiences`);

      for (const locale of LOCALES) {
        const loc = entry.locales[locale];
        assert.ok(loc.title.trim().length > 0, `${slug}.${locale}.title`);
        assert.ok(loc.tagline.trim().length > 0, `${slug}.${locale}.tagline`);
        assert.ok(loc.deliverable.trim().length > 0, `${slug}.${locale}.deliverable`);
        assert.equal(loc.cover?.src, `/solutions/${slug}/cover.png`);
        assert.ok(loc.cover && loc.cover.alt.trim().length > 10 && !loc.cover.alt.includes("TODO"), `${slug}.${locale}.coverAlt has real alt text`);
        assert.ok(loc.prompts.length >= 2 && loc.prompts.length <= 3, `${slug}.${locale}.prompts`);
        assert.ok(loc.problem.heading.length > 0 && loc.problem.paragraphs.length >= 1, `${slug}.${locale}.problem`);
        assert.ok(loc.howItWorks.steps.length >= 3 && loc.howItWorks.steps.length <= 4, `${slug}.${locale}.howItWorks`);
        assert.ok(loc.whatYouGet.table && loc.whatYouGet.table.rows.length >= 4, `${slug}.${locale}.whatYouGet`);
        assert.ok(loc.faq.length >= 3 && loc.faq.length <= 5, `${slug}.${locale}.faq`);
        assert.ok(loc.cta.label.length > 0 && loc.cta.heading.length > 0 && loc.cta.body.length > 0, `${slug}.${locale}.cta`);
      }
    }

    const amazonEntry = compiledSkills["amazon-category-report"]!;
    assert.equal(amazonEntry.category, "commerce");
    assert.deepEqual(amazonEntry.audiences, ["ecommerce"]);
  });

  it("requires the German article like the other locales", async () => {
    const valid = await readFile(amazonSolutionFile, "utf8");
    const parsed = parseSolutionMarkdown(valid, "skills/amazon-category-report/solution.md", "amazon-category-report");
    const locales = parsed.locales as Record<string, unknown>;
    assert.notDeepEqual(locales.de, locales.en);
    assert.throws(
      () => parseSolutionMarkdown(valid.split("\n## de\n")[0]!, "skills/amazon-category-report/solution.md", "amazon-category-report"),
      /missing locale section "de"/,
    );
  });

  it("rejects malformed solution.md frontmatter, sections, counts, tables, and missing assets", async () => {
    const valid = await readFile(amazonSolutionFile, "utf8");
    const cases: [string, (text: string) => string, string, RegExp][] = [
      ["missing frontmatter", (text) => text.replace(/^---[\s\S]*?---\n/, ""), "amazon-category-report", /missing frontmatter/],
      ["unknown frontmatter field", (text) => text.replace(/^order:/m, "extra: 1\norder:"), "amazon-category-report", /unknown frontmatter field "extra"/],
      ["invalid category", (text) => text.replace(/^category: commerce$/m, "category: finance"), "amazon-category-report", /category "finance" must be one of/],
      ["invalid audience", (text) => text.replace(/^audiences: \[ecommerce\]$/m, "audiences: [enterprise]"), "amazon-category-report", /audiences has unknown value "enterprise"/],
      ["reserved slug", (text) => text, "ecommerce", /collides with an audience solution page/],
      ["missing locale", (text) => text.split("\n## pt-BR\n")[0]!, "amazon-category-report", /missing locale section "pt-BR"/],
      ["cover without coverAlt", (text) => text.replace(/^- coverAlt: .*\n/m, ""), "amazon-category-report", /cover and coverAlt must be provided together/],
      ["too few prompts", (text) => text.replace(/### Prompts\n(?:- .*\n){3}/, "### Prompts\n- Only one prompt\n"), "amazon-category-report", /Prompts must have 2 to 3 items/],
      ["too few steps", (text) => text.replace(/\n3\. \*\*Collect[\s\S]*?(?=\n### What you get)/, "\n"), "amazon-category-report", /How it works must have 3 to 4 steps/],
      ["mismatched table row", (text) => text.replace("| 100 products across the category | first-batch-report.md |", "| 100 products across the category |"), "amazon-category-report", /table row 1 has 2 cells/],
      ["What you get without a table", (text) => text.replace(/^\|.*\|\n/gm, ""), "amazon-category-report", /What you get needs a sample table/],
      ["too few FAQ items", (text) => text.replace(/\n- \*\*Can I get[\s\S]*?(?=\n### CTA)/, "\n"), "amazon-category-report", /FAQ must have 3 to 5 items/],
    ];

    for (const [label, edit, slug, pattern] of cases) {
      assert.throws(() => parseSolutionMarkdown(edit(valid), `skills/${slug}/solution.md`, slug), pattern, label);
    }

    // Missing image asset on disk fails compileSkillSolutions.
    const tmp = await mkdtemp(join(tmpdir(), "waka-skill-solutions-"));
    try {
      await cp(join(repoRoot, "skills", "amazon-category-report"), join(tmp, "skills", "amazon-category-report"), { recursive: true });
      await writeFile(
        join(tmp, "skills", "amazon-category-report", "solution.md"),
        valid.replace("/solutions/amazon-category-report/cover.png", "/solutions/amazon-category-report/missing.png"),
      );
      await assert.rejects(() => compileSkillSolutions(tmp), /referenced image "\/solutions\/amazon-category-report\/missing\.png" does not exist/);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("skill-solutions accessors and CTA hrefs", () => {
  it("resolves slugs, audience matches, localized paths, and metadata titles cleanly", () => {
    assert.deepEqual(SKILL_SOLUTION_SLUGS, [
      "influencer-outreach",
      "ad-library-spy",
      "b2b-lead-finder",
      "amazon-category-report",
      "demand-signal-finder",
      "keyword-niche-research",
      "competitor-site-intel",
      "ai-visibility-check",
      "social-trend-radar",
      "voice-of-customer-miner",
      "account-tracker",
    ]);
    for (const slug of SKILL_SOLUTION_SLUGS) {
      assert.equal(isSkillSolutionPage(slug), true, `${slug} is a skill solution page`);
    }
    // An unpublished article has no page or list entry; the workbench gallery still reads its card from the compiled file.
    assert.deepEqual(COMPILED_SOLUTION_SLUGS.filter((slug) => !SKILL_SOLUTION_SLUGS.includes(slug)), ["cn-content-research"]);
    assert.equal(isSkillSolutionPage("cn-content-research"), false);
    assert.equal(skillSolutionOf("cn-content-research"), undefined);
    assert.equal(compiledSolutionOf("cn-content-research")?.slug, "cn-content-research");
    assert.equal(compiledSolutionOf("__proto__"), undefined);
    assert.equal(isSkillSolutionPage("ecommerce"), false);
    assert.equal(isSkillSolutionPage("__proto__"), false);

    const amazon = skillSolutionOf("amazon-category-report");
    assert.ok(amazon);
    assert.equal(skillSolutionHref("amazon-category-report"), "/solutions/amazon-category-report");
    assert.equal(skillSolutionLocalePath("amazon-category-report", "en"), "/solutions/amazon-category-report");
    assert.equal(skillSolutionLocalePath("amazon-category-report", "zh"), "/zh/solutions/amazon-category-report");
    assert.equal(skillSolutionLocalePath("amazon-category-report", "pt-BR"), "/pt-br/solutions/amazon-category-report");
    assert.equal(skillSolutionMetaTitle(amazon, "en"), "Amazon Category First-Batch Report · Setall");

    assert.deepEqual(
      skillSolutionsForAudience("agencies").map((item) => item.slug),
      ["influencer-outreach", "ad-library-spy", "b2b-lead-finder", "demand-signal-finder", "keyword-niche-research", "competitor-site-intel", "ai-visibility-check", "social-trend-radar", "account-tracker"],
    );
    assert.deepEqual(
      skillSolutionsForAudience("ecommerce").map((item) => item.slug),
      ["influencer-outreach", "ad-library-spy", "amazon-category-report", "social-trend-radar", "voice-of-customer-miner", "account-tracker"],
    );
    assert.deepEqual(
      skillSolutionsForAudience("tech").map((item) => item.slug),
      ["b2b-lead-finder", "demand-signal-finder", "keyword-niche-research", "competitor-site-intel", "ai-visibility-check", "voice-of-customer-miner"],
    );
    assert.equal(SKILL_SOLUTIONS.length, 11);
  });

  it("builds CTA hrefs that prefill /<skill> in chat and preserve post-auth destination when signed out", () => {
    for (const solution of SKILL_SOLUTIONS) {
      for (const locale of LOCALES) {
        const prompt = solution.locales[locale].prompts[0]!;
        const signedInHref = skillSolutionCtaHref(solution.slug, prompt, true);
        const signedOutHref = skillSolutionCtaHref(solution.slug, prompt, false);

        assert.ok(signedInHref.startsWith("/chat?prompt="), `${solution.slug}.${locale} signedInHref`);
        const parsedChat = new URL(signedInHref, "https://openwaka.com");
        assert.equal(parsedChat.pathname, "/chat");
        assert.equal(parsedChat.searchParams.get("prompt"), `/${solution.slug} ${prompt}`);

        const parsedLogin = new URL(signedOutHref, "https://openwaka.com");
        assert.equal(parsedLogin.pathname, "/login");
        const next = parsedLogin.searchParams.get("next");
        assert.equal(next, signedInHref);
        // Verify post-auth redirect sanitizer accepts the prefilled chat destination intact.
        assert.equal(sanitizeNextPath(next), signedInHref, `${solution.slug}.${locale} next survives sanitizeNextPath`);
      }
    }
  });

  it("routes the playbook library in every language", async () => {
    assert.match((await proxy(new NextRequest("http://localhost/playbooks"))).headers.get("x-middleware-rewrite") ?? "", /\/en\/playbooks$/);
    assert.equal((await proxy(new NextRequest("http://localhost/zh/playbooks"))).headers.get("location"), null);
    assert.equal((await proxy(new NextRequest("http://localhost/pt-br/playbooks"))).headers.get("location"), null);
  });

  it("lets static cover images under /solutions/ bypass next-intl middleware while routing article pages", async () => {
    const assetResponse = await proxy(new NextRequest("http://localhost/solutions/amazon-category-report/cover.png"));
    assert.equal(assetResponse.status, 200);
    assert.equal(assetResponse.headers.get("location"), null);
    assert.equal(assetResponse.headers.get("x-middleware-rewrite"), null);

    const pageResponse = await proxy(new NextRequest("http://localhost/solutions/amazon-category-report"));
    assert.match(pageResponse.headers.get("x-middleware-rewrite") ?? "", /\/en\/solutions\/amazon-category-report$/);
  });
});

describe("playbook categories", () => {
  it("are one list: the build check accepts exactly the categories the pages show, each named in every language", () => {
    assert.deepEqual(CATEGORIES, [...PLAYBOOK_CATEGORIES]);
    assert.deepEqual(AUDIENCES, [...SOLUTION_PAGES]);
    assert.deepEqual([...PLAYBOOK_CATEGORIES], ["leads", "seo", "ads-social", "commerce"]);
    for (const category of PLAYBOOK_CATEGORIES) {
      for (const locale of LOCALES) {
        const copy = PLAYBOOK_CATEGORY_COPY[category][locale];
        assert.ok(copy.label.trim().length > 0 && copy.blurb.trim().length > 0, `${category}.${locale}`);
      }
    }
    assert.equal(PLAYBOOK_CATEGORY_COPY.leads.zh.label, "找客户");
    assert.equal(PLAYBOOK_CATEGORY_COPY["ads-social"].zh.label, "广告与社媒");
  });

  it("put every playbook in one category, in category order and then by `order`", () => {
    for (const solution of SKILL_SOLUTIONS) {
      assert.ok((PLAYBOOK_CATEGORIES as readonly string[]).includes(solution.category), `${solution.slug} has category ${solution.category}`);
    }
    assert.deepEqual(
      groupByPlaybookCategory(SKILL_SOLUTIONS).map((group) => [group.category, group.items.map((item) => item.slug)]),
      [
        ["leads", ["influencer-outreach", "b2b-lead-finder", "demand-signal-finder"]],
        ["seo", ["keyword-niche-research", "competitor-site-intel", "ai-visibility-check"]],
        ["ads-social", ["ad-library-spy", "social-trend-radar", "voice-of-customer-miner", "account-tracker"]],
        ["commerce", ["amazon-category-report"]],
      ],
    );
  });

  it("fill the Solutions menu: audiences, one column per category with its first four playbooks, and the library link", () => {
    const messages = { en, zh, "pt-BR": ptBR, de };
    for (const locale of LOCALES) {
      const { solutions } = navMenus(messages[locale].Product as unknown as ProductMessages, locale, messages[locale].Landing.nav);
      assert.deepEqual(solutions.audiences.items.map((item) => item.href), ["/solutions/agencies", "/solutions/ecommerce", "/solutions/tech"]);
      assert.ok(solutions.audiences.label.length > 0);
      assert.deepEqual(solutions.categories.map((category) => category.id), [...PLAYBOOK_CATEGORIES]);
      assert.deepEqual(solutions.categories.map((category) => category.label), PLAYBOOK_CATEGORIES.map((category) => PLAYBOOK_CATEGORY_COPY[category][locale].label));
      for (const category of solutions.categories) {
        assert.ok(category.items.length >= 1 && category.items.length <= 4, `${locale} ${category.id} lists 1 to 4 playbooks`);
        for (const item of category.items) assert.ok(item.label.length > 0 && item.blurb.length > 0, `${locale} ${item.href}`);
      }
      assert.deepEqual(
        solutions.categories.flatMap((category) => category.items.map((item) => item.href)),
        // The menu shows the first four playbooks of each category by order; the library page lists the rest.
        groupByPlaybookCategory(SKILL_SOLUTIONS).flatMap((group) => group.items.slice(0, 4).map((item) => skillSolutionHref(item.slug))),
      );
      assert.deepEqual(solutions.all.href, PLAYBOOKS_PATH);
      assert.ok(solutions.all.label.length > 0);
    }
  });
});
