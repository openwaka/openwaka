import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { test } from "node:test";

test("sending a saved result from the web loads the chat channels without Playwright", async t => {
  // tsx loads the channels as CommonJS. Chat SDK exposes only its import condition.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  t.after(() => hook.deregister());
  // Playwright reads files while it loads, and only the PDF function ships them. Loading it here breaks the deployed route.
  await import("./resend-result");
  await Promise.all([import("../channels/slack"), import("../channels/teams"), import("../channels/telegram"),
    import("../channels/whatsapp"), import("../channels/imessage"), import("../channels/web")]);
  assert.equal(Object.keys(createRequire(import.meta.url).cache).find(path => path.includes("/playwright-core/")), undefined);
});
