import { createHash } from "crypto";
import { expect, open, test } from "nsh/test";

import type { ChatHistory } from "../../packages/protocol/src/api";
import { alwaysOffer } from "../../packages/protocol/src/connector-always-approve";
import { promptAnswers } from "../../packages/protocol/src/web-chat";

// Headless only: the platforms' test hosts take no links and cannot leave the app.
const SERVER = "http://localhost:3000";
const TOKEN = "session.signature";
const hello = (text = "Hi, I'm Waka.") => ({ body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text }] }] } satisfies ChatHistory });

/** A server that signs in whoever brings the code. */
function signInServer() {
  const exchanged: { code: string; verifier: string }[] = [];
  return {
    exchanged,
    network: {
      [`POST ${SERVER}/api/auth/native-app/session`]: (request: { body?: string | null }) => {
        exchanged.push(JSON.parse(request.body!));
        return { headers: { "set-auth-token": TOKEN }, body: { ok: true } };
      },
      [`GET ${SERVER}/eve/v1/web`]: (request: { headers: Record<string, string> }) => request.headers.authorization === `Bearer ${TOKEN}` ? hello() : { status: 401 },
    },
  };
}

test("signs in with the link that answers its own request", async () => {
  const { exchanged, network } = signInServer();
  const app = await open("./App.tsx", { network });
  await app.press("Sign in with your browser");
  const page = new URL(app.openedUrls()[0]!);
  expect(page.origin + page.pathname).toBe(`${SERVER}/native-sign-in`);

  await app.openWithUrl("waka://signed-in?code=forged&state=forged");
  expect(exchanged).toEqual([]);

  await app.openWithUrl(`waka://signed-in?code=issued&state=${page.searchParams.get("state")}`);
  await app.waitFor("text:Hi, I'm Waka.");
  expect(exchanged.length).toBe(1);
  expect(exchanged[0]!.code).toBe("issued");
  const digest = createHash("sha256").update(exchanged[0]!.verifier).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  expect(page.searchParams.get("challenge")).toBe(digest);
  expect(app.storage().token).toBe(TOKEN);
});

test("signs in with a link that starts the app again, once", async () => {
  const { exchanged, network } = signInServer();
  const closed = await open("./App.tsx", { network });
  await closed.press("Sign in with your browser");
  const urlScheme = `waka://signed-in?code=issued&state=${new URL(closed.openedUrls()[0]!).searchParams.get("state")}`;

  const app = await open("./App.tsx", { network, urlScheme, storage: closed.storage() });
  await app.waitFor("text:Hi, I'm Waka.");
  expect(exchanged.length).toBe(1);

  const { token: _, ...signedOut } = app.storage();
  const later = await open("./App.tsx", { network, urlScheme, storage: signedOut });
  await later.waitFor("text:Couldn't sign in. Try again.");
  expect(exchanged.length).toBe(1);
});

test("keeps a member without a team signed in, and goes on once there is a team", async () => {
  let team: { id: string; name: string } | null = null;
  const app = await open("./App.tsx", {
    storage: { token: TOKEN },
    network: {
      [`GET ${SERVER}/eve/v1/web`]: () => team ? hello() : { status: 401 },
      [`GET ${SERVER}/eve/v1/web/requests`]: () => team ? { body: { items: [] } } : { status: 401 },
      [`GET ${SERVER}/api/me/context`]: () => ({ body: { orgId: team?.id ?? null, organizations: team ? [team] : [] } }),
    },
  });
  await app.press("role:button[Create a team in your browser]");
  expect(app.openedUrls()).toEqual([`${SERVER}/onboarding/org`]);
  expect(app.storage().token).toBe(TOKEN);
  await app.setLifecycle("background");
  team = { id: "org", name: "Green Foods" };
  await app.setLifecycle("active");
  await app.waitFor("text:Hi, I'm Waka.", { timeout: 2000 });
});

test("reads the conversation again as soon as the person comes back or the computer wakes", async () => {
  let text = "Before.";
  const app = await open("./App.tsx", { storage: { token: TOKEN }, network: { [`GET ${SERVER}/eve/v1/web`]: () => hello(text) } });
  await app.waitFor("text:Before.");
  await app.setLifecycle("background");
  text = "While away.";
  await app.setLifecycle("active");
  await app.waitFor("text:While away.", { timeout: 2000 });
  text = "While asleep.";
  await app.wake();
  await app.waitFor("text:While asleep.", { timeout: 2000 });
});

test("counts a press when the conversation is read again before the finger lifts", async () => {
  const prompts = {
    "Stock": `Which report?\n\n1. Sales\n2. Stock\n\n${promptAnswers("ask", ["sales", "stock"])}`,
    "Always approve this tool": `<!--waka-always:session.ask-->  \nUpdate the price?  \n${alwaysOffer.en}\n\n1. Approve\n2. Always approve this tool\n3. Deny\n\n${promptAnswers("ask", ["approve", "always", "deny"])}`,
  };
  const pressed: string[] = [];
  for (const [option, text] of Object.entries(prompts)) {
    const app = await open("./App.tsx", {
      storage: { token: TOKEN },
      network: {
        [`GET ${SERVER}/eve/v1/web`]: () => hello(text),
        [`POST ${SERVER}/eve/v1/web`]: (request: { body?: string | null }) => {
          pressed.push(JSON.parse(request.body!).messages[0].metadata.answer.optionId);
          return { status: 503 };
        },
      },
    });
    // A click on a window in the background does the same: it brings the app to the front, which reads the conversation.
    await app.dragAndHold(`role:button[${option}]`, { x: 0, y: 0 });
    await app.wake();
    await app.drop();
    await app.wait(100);
  }
  expect(pressed).toEqual(["stock", "always"]);
});
