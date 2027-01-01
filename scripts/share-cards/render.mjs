// Render the checked-in JPEGs offline. Chrome and fonts are only needed when the artwork or copy changes.
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { openBrowser } from "../e2e/browser.mjs";
import headlines from "../../apps/web/i18n/share-cards.json" with { type: "json" };

const scenes = { playbooks: "library", terms: "legal", "delete-account": "legal", privacy: "approval", slack: "team", teams: "meeting" };
// The audience pages' art; the software and tech page shows the product drawing until it has its own
// (apps/web/components/landing/illustration.tsx does the same).
const audiences = { agencies: "agencies", ecommerce: "ecommerce", tech: "product" };
function illustration(id) {
  if (["home", "docs", "integrations"].includes(id)) return `./${id}.webp`;
  const [section, slug] = id.split("/");
  const scene = slug ? audiences[slug] ?? `tasks/${slug}` : scenes[section] ?? section;
  return `../../apps/web/public/editorial/${scene}.webp`;
}

const paths = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(headlines);
const browser = await openBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  // Fulfill only local art and type requests, without a running application or a web server.
  const root = resolve(import.meta.dirname, "../..");
  await page.route("https://cards.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: root + path });
  });
  await page.goto("https://cards.test/scripts/share-cards/card.html");
  for (const path of paths) {
    if (!Object.hasOwn(headlines, path)) throw new Error(`No share card defined for ${path}`);
    const id = path === "/" ? "home" : path.slice(1);
    for (const [lang, text] of Object.entries(headlines[path])) {
      if (!/^[^\n]+\n[^\n]+$/.test(text)) throw new Error(`Expected two lines for ${lang} ${path}`);
      const output = resolve(import.meta.dirname, "../../apps/web/public/og", lang.toLowerCase(), `${id}.jpg`);
      await mkdir(dirname(output), { recursive: true });
      await page.evaluate(async ({ lang, text, art, home }) => {
        document.documentElement.lang = lang;
        document.body.classList.toggle("home", home);
        document.querySelector("#art").src = art;
        const [first, last] = text.split("\n");
        const title = document.querySelector("h1");
        title.style.fontSize = "";
        title.querySelector("span").textContent = first;
        title.querySelector("em").textContent = last;
        await Promise.all([...document.images].map((image) => image.decode()));
        await document.fonts.ready;
        if ([...document.fonts].some(font => font.status === "error")) throw new Error("Missing Setall typeface");
        const size = parseFloat(getComputedStyle(title).fontSize);
        const width = home ? 460 : 507;
        title.style.fontSize = Math.floor(size * Math.min(1, width / title.offsetWidth)) + "px";
        if (title.offsetWidth > width + 2 || title.offsetHeight > 280) throw new Error(`Headline overflow: ${text}`);
      }, { lang, text, art: illustration(id), home: id === "home" });
      await page.screenshot({ path: output, type: "jpeg", quality: 87 });
    }
  }
} finally {
  await browser.close();
}
