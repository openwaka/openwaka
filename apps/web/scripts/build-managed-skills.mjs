// Embed repository-owned skill packages and compiled solution articles, independent of the runtime working directory.
import { access, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

export const SOLUTION_SCHEMA_VERSION = 1;

const LOCALES = ["en", "zh", "pt-BR", "de"];
// Same list as PLAYBOOK_CATEGORIES in lib/skill-categories.ts (lib/skill-solutions.test.ts checks they match).
export const CATEGORIES = ["leads", "seo", "ads-social", "commerce"];
const SETUPS = ["aisa", "ready"];
// Same list as SOLUTION_PAGES in lib/landing-path.ts (lib/skill-solutions.test.ts checks they match).
export const AUDIENCES = ["agencies", "ecommerce", "tech"];
const RESERVED_SOLUTION_SLUGS = new Set(AUDIENCES);
const FRONTMATTER_FIELDS = ["category", "setup", "featured", "order", "audiences"];
const REQUIRED_LOCALE_FIELDS = ["title", "tagline", "blurb", "deliverable"];
const OPTIONAL_LOCALE_FIELDS = ["cover", "coverAlt", "ogImage"];
const REQUIRED_SECTIONS = ["Prompts", "Problem", "How it works", "What you get", "FAQ", "CTA"];

const IMAGE_LINE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/;
const BULLET_TITLED = /^-\s+\*\*(.+?)\*\*[:：]\s*(.+)$/;
const STEP_INLINE = /^(\d+)\.\s+\*\*(.+?)\*\*[:：]\s*(.+)$/;
const STEP_HEAD = /^(\d+)\.\s+\*\*(.+?)\*\*\s*$/;
const FAQ_ITEM = /^-\s+\*\*(.+?)\*\*\s*(.*)$/;

function parseFrontmatter(text, file) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) throw new Error(`${file}: missing frontmatter`);
  const raw = Object.create(null);
  for (const [index, line] of match[1].split("\n").entries()) {
    if (!line.trim()) continue;
    const field = /^([A-Za-z]+):(?:\s+(.*))?$/.exec(line);
    if (!field) throw new Error(`${file}: frontmatter line ${index + 2} is not "key: value"`);
    const [, key, value = ""] = field;
    if (key in raw) throw new Error(`${file}: duplicate frontmatter field "${key}"`);
    if (!FRONTMATTER_FIELDS.includes(key)) throw new Error(`${file}: unknown frontmatter field "${key}"`);
    raw[key] = value.trim();
  }

  if (!raw.category) throw new Error(`${file}: missing frontmatter field "category"`);
  if (!CATEGORIES.includes(raw.category)) {
    throw new Error(`${file}: category "${raw.category}" must be one of ${CATEGORIES.join(", ")}`);
  }

  const setup = raw.setup || "aisa";
  if (!SETUPS.includes(setup)) {
    throw new Error(`${file}: setup "${setup}" must be one of ${SETUPS.join(", ")}`);
  }

  let featured = true;
  if ("featured" in raw) {
    if (raw.featured !== "true" && raw.featured !== "false") {
      throw new Error(`${file}: featured must be "true" or "false"`);
    }
    featured = raw.featured === "true";
  }

  let order = 50;
  if ("order" in raw) {
    if (!/^[1-9]\d*$/.test(raw.order)) throw new Error(`${file}: order must be a positive integer`);
    order = Number(raw.order);
  }

  let audiences = [];
  if ("audiences" in raw) {
    const list = /^\[(.*)\]$/.exec(raw.audiences);
    if (!list) throw new Error(`${file}: audiences must be a list like [ecommerce]`);
    const items = list[1].trim() ? list[1].split(",").map((item) => item.trim()) : [];
    const seen = new Set();
    for (const item of items) {
      if (!AUDIENCES.includes(item)) {
        throw new Error(`${file}: audiences has unknown value "${item}" (allowed: ${AUDIENCES.join(", ")})`);
      }
      if (seen.has(item)) throw new Error(`${file}: audiences lists "${item}" twice`);
      seen.add(item);
    }
    audiences = items;
  }

  return {
    meta: { category: raw.category, setup, featured, order, audiences },
    body: text.slice(match[0].length).trim(),
  };
}

function splitByHeading(text, level, file, context) {
  const prefix = "#".repeat(level) + " ";
  const lines = text.split("\n");
  const preamble = [];
  const sections = [];
  let current = null;

  for (const line of lines) {
    if (line.startsWith(prefix) && !line.startsWith("#".repeat(level + 1))) {
      const name = line.slice(prefix.length).trim();
      if (!name) throw new Error(`${file}: empty H${level} heading in ${context}`);
      current = { name, lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      preamble.push(line);
    }
  }
  return {
    preamble: preamble.join("\n").trim(),
    sections: sections.map((section) => ({ name: section.name, body: section.lines.join("\n").trim() })),
  };
}

function parseKeyValueBullets(text, requiredKeys, optionalKeys, file, context) {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const values = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^-\s+([A-Za-z]+):\s*(.+)$/.exec(trimmed);
    if (!match) throw new Error(`${file}: invalid key-value bullet in ${context}: "${trimmed}"`);
    const [, key, value] = match;
    if (!allowed.has(key)) throw new Error(`${file}: unknown field "${key}" in ${context}`);
    if (Object.hasOwn(values, key)) throw new Error(`${file}: duplicate field "${key}" in ${context}`);
    const cleaned = value.trim();
    if (!cleaned) throw new Error(`${file}: empty field "${key}" in ${context}`);
    values[key] = cleaned;
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(values, key)) throw new Error(`${file}: missing field "${key}" in ${context}`);
  }
  return values;
}

function extractHeading(text, file, context) {
  const lines = text.split("\n");
  const firstIndex = lines.findIndex((line) => line.trim().length > 0);
  if (firstIndex < 0) throw new Error(`${file}: empty section ${context}`);
  const first = lines[firstIndex].trim();
  if (!first.startsWith("#### ")) {
    throw new Error(`${file}: ${context} must start with a "#### Heading" line`);
  }
  const heading = first.slice(5).trim();
  if (!heading) throw new Error(`${file}: empty heading in ${context}`);
  return { heading, rest: lines.slice(firstIndex + 1).join("\n").trim() };
}

function parsePrompts(body, file, locale) {
  const items = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith("- ")) {
      throw new Error(`${file}: ${locale} Prompts must be bullet items ("- ...")`);
    }
    const prompt = trimmed.slice(2).trim();
    if (!prompt) throw new Error(`${file}: empty prompt in ${locale}`);
    items.push(prompt);
  }
  if (items.length < 2 || items.length > 3) {
    throw new Error(`${file}: ${locale} Prompts must have 2 to 3 items (found ${items.length})`);
  }
  return items;
}

function parseProblem(body, file, locale) {
  const context = `${locale} Problem`;
  const { heading, rest } = extractHeading(body, file, context);
  const paragraphs = [];
  const points = [];
  let paragraphLines = [];

  const flushParagraph = () => {
    if (paragraphLines.length) {
      paragraphs.push(paragraphLines.join(" ").trim());
      paragraphLines = [];
    }
  };

  for (const line of rest.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    if (trimmed.startsWith("- ")) {
      flushParagraph();
      const titled = BULLET_TITLED.exec(trimmed);
      if (titled) {
        points.push({ h: titled[1].trim(), b: titled[2].trim() });
      } else {
        const text = trimmed.slice(2).trim();
        if (!text) throw new Error(`${file}: empty bullet in ${context}`);
        points.push({ h: "", b: text });
      }
      continue;
    }
    paragraphLines.push(trimmed);
  }
  flushParagraph();

  if (paragraphs.length === 0) throw new Error(`${file}: ${context} needs at least one paragraph`);
  return { heading, paragraphs, points };
}

function parseTableCells(line) {
  const inner = line.replace(/^\|/, "").replace(/\|$/, "");
  return inner.split("|").map((cell) => cell.trim());
}

function parseWhatYouGet(body, file, locale) {
  const context = `${locale} What you get`;
  const { heading, rest } = extractHeading(body, file, context);
  const paragraphs = [];
  const bullets = [];
  const images = [];
  const tableLines = [];
  let paragraphLines = [];

  const flushParagraph = () => {
    if (paragraphLines.length) {
      paragraphs.push(paragraphLines.join(" ").trim());
      paragraphLines = [];
    }
  };

  for (const line of rest.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    if (trimmed.startsWith("|")) {
      flushParagraph();
      tableLines.push(trimmed);
      continue;
    }
    if (trimmed.startsWith("![")) {
      flushParagraph();
      const match = IMAGE_LINE.exec(trimmed);
      if (!match) throw new Error(`${file}: invalid image syntax in ${context}: "${trimmed}"`);
      const [, alt, src, caption] = match;
      if (!alt.trim()) throw new Error(`${file}: image in ${context} needs non-empty alt text`);
      if (!src.startsWith("/solutions/")) {
        throw new Error(`${file}: image "${src}" in ${context} must live under /solutions/`);
      }
      images.push({ src, alt: alt.trim(), ...(caption?.trim() ? { caption: caption.trim() } : {}) });
      continue;
    }
    if (trimmed.startsWith("- ")) {
      flushParagraph();
      const item = trimmed.slice(2).trim();
      if (!item) throw new Error(`${file}: empty bullet in ${context}`);
      bullets.push(item);
      continue;
    }
    paragraphLines.push(trimmed);
  }
  flushParagraph();

  if (paragraphs.length === 0) throw new Error(`${file}: ${context} needs at least one paragraph`);

  // The page renders "What you get" (and the hero's deliverable link targets it) around this table, so it is required.
  if (tableLines.length === 0) throw new Error(`${file}: ${context} needs a sample table`);
  let table = null;
  if (tableLines.length > 0) {
    if (tableLines.length < 3) {
      throw new Error(`${file}: ${context} table needs header, separator, and at least one data row`);
    }
    const columns = parseTableCells(tableLines[0]);
    const separator = parseTableCells(tableLines[1]);
    if (columns.some((col) => !col) || separator.length !== columns.length || !separator.every((cell) => /^:?-{3,}:?$/.test(cell))) {
      throw new Error(`${file}: ${context} table has an invalid header or separator row`);
    }
    const rows = tableLines.slice(2).map((rowLine, index) => {
      const cells = parseTableCells(rowLine);
      if (cells.length !== columns.length) {
        throw new Error(`${file}: ${context} table row ${index + 1} has ${cells.length} cells (expected ${columns.length})`);
      }
      return cells;
    });
    table = { columns, rows };
  }

  if (!table && images.length === 0) {
    throw new Error(`${file}: ${context} must include a sample table or at least one sample image`);
  }

  return { heading, paragraphs, bullets, table, images };
}

function parseSteps(body, file, locale) {
  const context = `${locale} How it works`;
  const { heading, rest } = extractHeading(body, file, context);
  const steps = [];
  let current = null;

  for (const line of rest.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const inline = STEP_INLINE.exec(trimmed);
    if (inline) {
      const [, num, title, description] = inline;
      if (Number(num) !== steps.length + 1) {
        throw new Error(`${file}: ${context} steps must be numbered sequentially starting at 1`);
      }
      current = { title: title.trim(), body: description.trim() };
      steps.push(current);
      continue;
    }
    const head = STEP_HEAD.exec(trimmed);
    if (head) {
      const [, num, title] = head;
      if (Number(num) !== steps.length + 1) {
        throw new Error(`${file}: ${context} steps must be numbered sequentially starting at 1`);
      }
      current = { title: title.trim(), body: "" };
      steps.push(current);
      continue;
    }
    if (!current) throw new Error(`${file}: invalid step line in ${context}: "${trimmed}"`);
    current.body = current.body ? `${current.body} ${trimmed}` : trimmed;
  }

  if (steps.length < 3 || steps.length > 4) {
    throw new Error(`${file}: ${context} must have 3 to 4 steps (found ${steps.length})`);
  }
  for (const step of steps) {
    if (!step.title || !step.body) throw new Error(`${file}: incomplete step in ${context}`);
  }
  return { heading, steps };
}

function parseFaq(body, file, locale) {
  const context = `${locale} FAQ`;
  const items = [];
  let current = null;

  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = FAQ_ITEM.exec(trimmed);
    if (match) {
      current = { q: match[1].trim(), a: match[2].trim() };
      items.push(current);
      continue;
    }
    if (!current) throw new Error(`${file}: invalid FAQ line in ${context}: "${trimmed}"`);
    current.a = current.a ? `${current.a} ${trimmed}` : trimmed;
  }

  if (items.length < 3 || items.length > 5) {
    throw new Error(`${file}: ${context} must have 3 to 5 items (found ${items.length})`);
  }
  for (const item of items) {
    if (!item.q || !item.a) throw new Error(`${file}: incomplete FAQ item in ${context}`);
  }
  return items;
}

/**
 * Parse and strictly validate one `skills/<slug>/solution.md` document.
 * Keeps the schema small so each skill owns one file for its landing article, in-product card, and prompts.
 */
export function parseSolutionMarkdown(text, file, slug) {
  if (RESERVED_SOLUTION_SLUGS.has(slug)) {
    throw new Error(`${file}: skill slug "${slug}" collides with an audience solution page`);
  }
  const normalized = text.replace(/\r\n/g, "\n");
  const { meta, body } = parseFrontmatter(normalized, file);
  if (/^#\s/m.test(body)) throw new Error(`${file}: body must not contain an H1; use "## <locale>" sections`);

  const { preamble, sections: localeSections } = splitByHeading(body, 2, file, "root");
  if (preamble) throw new Error(`${file}: unexpected text before the first "## <locale>" section`);

  const seenLocales = new Set();
  const locales = {};

  for (const localeSection of localeSections) {
    const locale = localeSection.name;
    if (!LOCALES.includes(locale)) {
      throw new Error(`${file}: unknown locale section "${locale}" (expected ${LOCALES.join(", ")})`);
    }
    if (seenLocales.has(locale)) throw new Error(`${file}: duplicate locale section "${locale}"`);
    seenLocales.add(locale);

    const { preamble: metaBlock, sections: subSections } = splitByHeading(localeSection.body, 3, file, locale);
    const fields = parseKeyValueBullets(metaBlock, REQUIRED_LOCALE_FIELDS, OPTIONAL_LOCALE_FIELDS, file, `${locale} metadata`);
    if (Boolean(fields.cover) !== Boolean(fields.coverAlt)) {
      throw new Error(`${file}: ${locale} cover and coverAlt must be provided together`);
    }
    if (fields.cover && !fields.cover.startsWith("/solutions/")) {
      throw new Error(`${file}: ${locale} cover "${fields.cover}" must live under /solutions/`);
    }
    if (fields.ogImage && !fields.ogImage.startsWith("/solutions/")) {
      throw new Error(`${file}: ${locale} ogImage "${fields.ogImage}" must live under /solutions/`);
    }

    const foundNames = subSections.map((section) => section.name);
    if (foundNames.join("\n") !== REQUIRED_SECTIONS.join("\n")) {
      throw new Error(
        `${file}: ${locale} must have these H3 sections in order: ${REQUIRED_SECTIONS.join(" / ")} (found: ${foundNames.join(" / ") || "none"})`,
      );
    }

    const byName = Object.fromEntries(subSections.map((section) => [section.name, section.body]));
    const prompts = parsePrompts(byName.Prompts, file, locale);
    const problem = parseProblem(byName.Problem, file, locale);
    const howItWorks = parseSteps(byName["How it works"], file, locale);
    const whatYouGet = parseWhatYouGet(byName["What you get"], file, locale);
    const faq = parseFaq(byName.FAQ, file, locale);
    const cta = parseKeyValueBullets(byName.CTA, ["label", "heading", "body"], [], file, `${locale} CTA`);

    locales[locale] = {
      title: fields.title,
      tagline: fields.tagline,
      blurb: fields.blurb,
      deliverable: fields.deliverable,
      ...(fields.cover ? { cover: { src: fields.cover, alt: fields.coverAlt } } : {}),
      ...(fields.ogImage ? { ogImage: fields.ogImage } : {}),
      prompts,
      problem,
      howItWorks,
      whatYouGet,
      faq,
      cta,
    };
  }

  for (const locale of LOCALES) {
    if (!seenLocales.has(locale)) throw new Error(`${file}: missing locale section "${locale}"`);
  }

  return { slug, ...meta, locales };
}

async function verifyAssetExists(publicDir, src, file) {
  const relative = normalize(src.replace(/^\/+/, ""));
  if (relative.startsWith("..")) throw new Error(`${file}: invalid asset path "${src}"`);
  const fullPath = join(publicDir, relative);
  try {
    await access(fullPath);
  } catch {
    throw new Error(`${file}: referenced image "${src}" does not exist at ${fullPath}`);
  }
}

async function collectSkillFiles(root, relative, bundle) {
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "__pycache__") continue;
    if (root.endsWith("/site-starter") && ["node_modules", "next-env.d.ts", "tsconfig.tsbuildinfo"].includes(entry.name)) continue;
    const path = relative ? relative + "/" + entry.name : entry.name;
    // Keep editorial solution.md out of the runtime skill package shipped to the agent sandbox and zips.
    if (path === "solution.md") continue;
    if (entry.isDirectory()) await collectSkillFiles(root, path, bundle);
    else if (entry.isFile()) {
      const file = join(root, path);
      bundle.files[path] = (await readFile(file)).toString("base64");
      if ((await stat(file)).mode & 0o111) bundle.executable.push(path);
    }
  }
}

/** Compile every `skills/<slug>/solution.md` into the structured skill-solutions bundle. */
export async function compileSkillSolutions(repoRoot) {
  const skillsRoot = join(repoRoot, "skills");
  const publicDir = join(repoRoot, "apps", "web", "public");
  const skills = {};

  const entries = (await readdir(skillsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const solutionPath = join(skillsRoot, entry.name, "solution.md");
    let source;
    try {
      source = await readFile(solutionPath, "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
    const file = `skills/${entry.name}/solution.md`;
    const parsed = parseSolutionMarkdown(source, file, entry.name);
    for (const locale of LOCALES) {
      const loc = parsed.locales[locale];
      if (loc.cover) await verifyAssetExists(publicDir, loc.cover.src, file);
      if (loc.ogImage) await verifyAssetExists(publicDir, loc.ogImage, file);
      for (const image of loc.whatYouGet.images) {
        await verifyAssetExists(publicDir, image.src, file);
      }
    }
    skills[entry.name] = parsed;
  }

  return { schemaVersion: SOLUTION_SCHEMA_VERSION, skills };
}

/** Chat and the gallery need cards. Only the skill overview also needs the instructions. */
function workbenchPlaybooks(skills) {
  const cards = {}, steps = {};
  for (const [slug, { category, setup, featured, order, locales }] of Object.entries(skills)) {
    const localized = (get) => Object.fromEntries(LOCALES.map((locale) => [locale, get(locales[locale])]));
    cards[slug] = {
      category, setup, featured, order,
      title: localized((copy) => copy.title),
      tagline: localized((copy) => copy.tagline),
      deliverable: localized((copy) => copy.deliverable),
      prompts: localized((copy) => copy.prompts),
      cover: locales.en.cover && { src: locales.en.cover.src, alt: localized((copy) => copy.cover?.alt ?? copy.title) },
    };
    steps[slug] = localized((copy) => copy.howItWorks.steps);
  }
  return { cards, steps };
}

/** Compile every skill folder into the managed-skills runtime bundle (excluding solution.md). */
export async function compileManagedSkills(repoRoot) {
  const skillsRoot = join(repoRoot, "skills");
  const skills = Object.create(null);
  const entries = (await readdir(skillsRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const bundle = { files: Object.create(null), executable: [] };
    await collectSkillFiles(join(skillsRoot, entry.name), "", bundle);
    skills[entry.name] = bundle;
  }
  return skills;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const managedDest = fileURLToPath(new URL("../lib/generated/managed-skills.json", import.meta.url));
  const solutionsDest = fileURLToPath(new URL("../lib/generated/skill-solutions.json", import.meta.url));

  Promise.all([compileManagedSkills(repoRoot), compileSkillSolutions(repoRoot)])
    .then(async ([managed, solutions]) => {
      await mkdir(dirname(managedDest), { recursive: true });
      const starter = { files: Object.create(null), executable: [] };
      await collectSkillFiles(join(repoRoot, "site-starter"), "", starter);
      await writeFile(join(dirname(managedDest), "site-starter.json"), JSON.stringify(starter.files));
      await writeFile(managedDest, JSON.stringify(managed));
      await writeFile(solutionsDest, JSON.stringify(solutions));
      const { cards, steps } = workbenchPlaybooks(solutions.skills);
      await writeFile(join(dirname(solutionsDest), "skill-cards.json"), JSON.stringify(cards));
      await writeFile(join(dirname(solutionsDest), "skill-steps.json"), JSON.stringify(steps));
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
