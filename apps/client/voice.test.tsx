import { expect, open, test, type App } from "nsh/test";

/** A headless run has no web view to record with. The iOS simulator's has a microphone that beeps. */
function headless(app: App) {
  try {
    return Boolean(app.workCounts());
  } catch {
    return false;
  }
}

const SERVER = "https://waka.test";

test("puts what the person says into the composer, after two failures without telling it again", async () => {
  const types: (string | undefined)[] = [];
  const replies: { status?: number; body: unknown }[] = [{ status: 502, body: {} }, { status: 402, body: { error: "no_credits" } }, { body: { text: "周五之前发给老王" } }];
  const app = await open("./App.tsx", {
    storage: { server: SERVER, token: "session.signature" }, localeSettings: { languages: ["en"] },
    network: {
      [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: "Hi, I'm Waka." }] }], pending: [], handled: [] } },
      [`POST ${SERVER}/api/me/voice`]: ({ headers }) => {
        types.push(Object.entries(headers).find(([name]) => name.toLowerCase() === "content-type")?.[1]);
        return replies.shift()!;
      },
    },
  });
  await app.waitFor("id:ask");
  if (!app.count("id:composer")) await app.press("id:ask");
  await app.waitFor("text:Hi, I'm Waka.");
  await app.type("id:composer", "报告");
  await app.press("role:button[Speak]");
  await app.press("role:button[Discard recording]");
  await app.waitFor("id:composer");
  expect(app.value("id:composer")).toBe("报告");
  if (headless(app)) return;
  await app.press("role:button[Speak]");
  await app.waitFor("text:0:01", { timeout: 15_000 });
  await app.press("role:button[Done]");
  await app.waitFor("role:button[Try again]");
  await app.press("role:button[Try again]");
  await app.waitFor("text:Your team has used up its Waka credits. Your recording is still here.");
  await app.press("role:button[Try again]");
  await app.waitFor("id:composer");
  expect(app.value("id:composer")).toBe("报告周五之前发给老王");
  expect(types).toEqual(["audio/wav", "audio/wav", "audio/wav"]);
});

test("discards a recording on a computer with Escape, as its button says", async () => {
  const app = await open("./App.tsx", {
    platform: "macos", width: 1280, height: 800, storage: { server: SERVER, token: "session.signature" }, localeSettings: { languages: ["en"] },
    network: { [`GET ${SERVER}/eve/v1/web*`]: { body: { messages: [{ id: "hello", role: "assistant", parts: [{ type: "text", text: "Hi, I'm Waka." }] }], pending: [], handled: [] } } },
  });
  await app.waitFor("text:Hi, I'm Waka.");
  await app.type("id:composer", "Report");
  await app.press("role:button[Speak]");
  await app.hover("role:button[Discard recording]");
  await app.waitFor("text:Esc");
  await app.keyboard.press("escape");
  await app.waitFor("id:composer");
  expect(app.value("id:composer")).toBe("Report");
});
