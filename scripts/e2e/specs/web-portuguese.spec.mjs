import pt from "../../../apps/web/messages/pt-BR.json" with { type: "json" };
import zh from "../../../apps/web/messages/zh.json" with { type: "json" };
import { copy, load } from "../copy.mjs";
import { test } from "../harness.mjs";

const { signInCodeEmail } = await load("lib/auth/sign-in-code-email.ts");
const headline = (lines) => new RegExp(lines.map((line) => RegExp.escape(line)).join("\\s*"));

test("locale: Portuguese browser suggestion, landing, sign-up email and saved preference", async t => {
  const page = await t.page(null, { locale: "pt-BR", viewport: { width: 390, height: 844 } });
  await page.context().clearCookies();
  await page.context().setExtraHTTPHeaders({ "accept-language": "pt-BR,pt;q=0.9,en;q=0.8" });
  // The suggestion bar reads the browser's languages, which the harness leaves at the browser default.
  await page.addInitScript(() => Object.defineProperty(navigator, "languages", { get: () => ["pt-BR", "pt", "en"] }));
  // `/` stays English for every browser; a bar in Portuguese offers the Portuguese address.
  await page.goto("/");
  await page.getByRole("heading", { level: 1, name: /your team’s AI coworker\./ }).waitFor({ timeout: 60_000 });
  const offer = page.getByRole("complementary", { name: "Esta página também está disponível em português." });
  await offer.getByRole("link", { name: "Ver em português" }).waitFor({ timeout: 30_000 });
  await t.screenshot(page, "01-landing-suggestion-pt", { caption: "A Brazilian Portuguese browser on / sees English with a bar that offers the Portuguese page." });
  await offer.getByRole("link", { name: "Ver em português" }).click();
  await page.getByRole("heading", { level: 1, name: headline(pt.Landing.hero.title) }).waitFor({ timeout: 60_000 });
  t.assert.equal(new URL(page.url()).pathname, "/pt-br");
  await page.waitForFunction(() => document.documentElement.lang === "pt-BR");
  t.assert.equal(await offer.count(), 0, "no bar once the page is in the preferred language");
  await t.screenshot(page, "01-landing-pt", { caption: "The Portuguese landing page at /pt-br on mobile." });
  t.assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  // A click does nothing until the page's scripts have started, which takes long on a busy machine.
  const menu = page.locator('header button[aria-haspopup="dialog"]');
  await t.waitFor(async () => {
    if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
    return await menu.getAttribute("aria-expanded") === "true";
  }, { message: "the menu button to work" });
  await page.getByRole("dialog").getByRole("combobox", { name: "Idioma" }).click();
  await page.getByRole("option", { name: "简体中文" }).click();
  await page.getByRole("heading", { level: 1, name: headline(zh.Landing.hero.title) }).waitFor();
  await page.goto("/login");
  await page.getByRole("combobox", { name: "语言" }).click();
  await page.getByRole("option", { name: "Português (Brasil)" }).click();
  await page.getByText(copy["pt-BR"].loginTitle, { exact: true }).waitFor();
  const picker = page.getByRole("combobox", { name: "Idioma", exact: true });
  await picker.click();
  const list = page.getByRole("listbox");
  await list.getByRole("option", { name: "Português (Brasil)", selected: true }).waitFor();
  await t.waitFor(async () => {
    const menu = await list.boundingBox();
    const trigger = await picker.boundingBox();
    return menu && trigger && menu.y >= 0 && menu.y + menu.height <= trigger.y + 1;
  });
  await t.screenshot(page, "sign-in-language-menu", { caption: "On the Portuguese sign-in page, the language list opens above the footer and fits the mobile viewport." });
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "hidden" });
  const email = `${t.uid("pt-")}@example.test`;
  const since = t.mail.cursor();
  await page.getByLabel("E-mail de trabalho", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Continuar com e-mail", exact: true }).click();
  const mail = await t.mail.waitFor(m => m.to === email, { since });
  const code = /^\d{6}/.exec(mail.subject)?.[0];
  t.assert.equal(mail.subject, signInCodeEmail({ email, code, minutes: 10, locale: "pt-BR" }).subject, "the fake inbox receives a Portuguese sign-in email");
  await page.getByLabel("Código recebido por e-mail", { exact: true }).waitFor();
  await t.screenshot(page, "02-sign-in-pt", { caption: "The Portuguese sign-in form requests a code and the test inbox receives a matching email." });
  await page.getByLabel("Código recebido por e-mail", { exact: true }).fill(code);
  // A new account names its team first, in Portuguese, then lands on the setup page.
  await page.waitForURL("**/onboarding/org", { timeout: 60_000 });
  await page.getByLabel("Nome da equipe", { exact: true }).fill("Padaria Boa");
  await page.getByRole("button", { name: "Criar e continuar", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/setup", { timeout: 60_000 });
  await page.getByRole("heading", { name: copy["pt-BR"].setupTitle }).waitFor({ timeout: 60_000 });
  t.assert.equal((await t.query('SELECT locale FROM "user" WHERE email=$1', [email]))[0].locale, "pt-BR");
  await page.goto("/does-not-exist");
  await page.getByRole("heading", { name: "Página não encontrada" }).waitFor();
  // A signed-out picker changes this browser; signing in adopts the existing account preference.
  const returning = await t.page(null, { locale: "en" });
  await returning.goto("/login");
  await returning.getByRole("combobox", { name: "Language", exact: true }).click();
  await returning.getByRole("option", { name: "Português (Brasil)" }).click();
  await returning.getByRole("combobox", { name: "Idioma", exact: true }).click();
  await returning.getByRole("option", { name: "English", exact: true }).click();
  const returningSince = t.mail.cursor();
  await returning.getByLabel("Work email", { exact: true }).fill(email);
  await returning.getByRole("button", { name: "Continue with email", exact: true }).click();
  const returningMail = await t.mail.waitFor(m => m.to === email, { since: returningSince });
  const returningCode = /^\d{6}/.exec(returningMail.subject)?.[0];
  t.assert.equal(returningMail.subject, signInCodeEmail({ email, code: returningCode, minutes: 10, locale: "en" }).subject);
  await returning.getByLabel("Code from your email", { exact: true }).fill(returningCode);
  await returning.waitForURL("**/chat", { timeout: 60_000 });
  // The console adopts the account's saved Portuguese.
  await returning.getByRole("textbox", { name: copy["pt-BR"].chatPlaceholder }).waitFor();
  t.assert.equal((await t.query('SELECT locale FROM "user" WHERE email=$1', [email]))[0].locale, "pt-BR");
  t.assert.deepEqual([...page.errors, ...returning.errors].filter(e => !/\/api\/me\/context/.test(e)), []);
  // For the 404 page: see "root 404" in web-landing.spec.mjs.
}, { timeout: 150_000, nextDev: true });
