import { createHash, randomBytes } from "node:crypto";
import { copy } from "../copy.mjs";
import { test } from "../harness.mjs";

test("native app: the browser page signs the app in, but only for a team that has it", async t => {
  const maya = await t.user("Maya Silva"), jon = await t.user("Jon Park");
  const team = await t.team(maya, "Northwind");
  await t.team(jon, "Harbor Goods");
  const web = await t.stack.startWeb("auth-native-app", { WAKA_FLAG_NATIVE_CLIENT: team.id });
  const verifier = randomBytes(32).toString("base64url");
  const link = `${web.url}/native-sign-in?${new URLSearchParams({ challenge: createHash("sha256").update(verifier).digest("base64url"), state: "fixture" })}`;
  const confirm = async user => {
    const page = await t.page(user);
    await page.goto(link);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    return page;
  };
  try {
    const refused = await confirm(jon);
    await refused.getByText(copy.en.nativeSignInNotOpen).waitFor();
    await t.screenshot(refused, "not-open", { caption: "Jon's team does not have the app yet, and the page says so." });

    const page = await confirm(maya);
    const digits = await page.getByText(/^\d{3} \d{3}$/).textContent();
    await t.screenshot(page, "digits", { caption: "The page opens the app, and shows six digits in case nothing happens." });
    const session = await fetch(`${web.url}/api/auth/native-app/session`, { method: "POST", headers: { "content-type": "application/json", origin: web.url },
      body: JSON.stringify({ code: digits.replace(" ", ""), verifier }) });
    t.assert.equal(session.status, 200, await session.clone().text());
    const me = await fetch(`${web.url}/api/me/context`, { headers: { authorization: `Bearer ${session.headers.get("set-auth-token")}` } });
    t.assert.equal((await me.json()).orgId, team.id);
  } finally {
    await web.stop();
  }
}, { timeout: 180_000 });
