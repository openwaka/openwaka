import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestUsers, makeTestMember } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { savePersonalContext } from "../../lib/api/personal-context";
import { placeholderEmail } from "./slack-member";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { snapshotOf } = requireEve("#protocol/session-projection/session-view.js");
after(() => db.$client.end());

type Definition = { description?: string; inputSchema?: z.ZodType; content?: string; role?: string };

/** Everything the provider reads ahead of the conversation, so everything that has to stay the same to keep its cache. */
function promptPrefix(ctx: object): Promise<Record<string, unknown>> {
  return contextStorage.run(new ContextContainer(), () => readPrefix({ ...ctx, view: snapshotOf(emptySessionView()) }));
}

async function readPrefix(ctx: object) {
  const prefix: Record<string, unknown> = {};
  for (const folder of ["instructions", "tools", "skills"]) {
    for (const file of readdirSync(new URL(`../${folder}/`, import.meta.url)).filter(name => /(?<!\.test)\.ts$/.test(name))) {
      const evaluate = dynamicEvaluate((await import(`../${folder}/${file}`)).default);
      const value = evaluate && await evaluate(ctx);
      if (!value) continue;
      if (folder === "instructions") {
        if (value.role !== "user") prefix[file] = value.content;
        continue;
      }
      for (const [name, item] of Object.entries(value as Record<string, Definition>)) {
        prefix[`${file}:${name}`] = [item.description, item.content, item.inputSchema && z.toJSONSchema(item.inputSchema, { unrepresentable: "any", io: "input" })];
      }
    }
  }
  return prefix;
}

test("a shared room keeps the same system prompt and tools when another member speaks", async t => {
  // save_attachment imports the WhatsApp channel. Chat SDK exposes only its import condition under tsx.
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
  const userId = randomUUID();
  const email = userId + "@example.test";
  const f = await slackWorkspace(t, { UOTHER: email });
  Object.assign(process.env, {
    WAKA_FLAG_CLOUD_BROWSER: f.orgId, AISA_API_KEY: "fixture", OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture", OOMOL_PROJECT_ID: "fixture",
  });
  await db.insert(tables.user).values({ id: userId, name: "Peer", email, emailVerified: true, locale: "zh", timeZone: "Asia/Shanghai" });
  await makeTestMember(f.orgId, userId);
  t.after(() => dropTestUsers([userId]));
  const memberId = `m-${f.orgId}-${userId}`;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, memberId));
  await savePersonalContext({ organizationId: f.orgId, userId }, workspaceBlobStore(), { instructions: "Prefer bullets.", revision: null });
  async function check(who: string) {
    for (const channel of ["CPUBLIC", "CPRIVATE", "GROOM"]) {
      const first = f.makeContext(channel);
      const second = f.makeContext(channel);
      second.session.id = first.session.id;
      second.session.auth.initiator = first.session.auth.current;
      second.session.auth.current = memberAuth("waka-slack", { orgId: f.orgId, userId, memberId },
        { ...first.session.auth.current.attributes, slackUserId: "UOTHER" });
      const before = await promptPrefix(first);
      assert.ok(before["reminders.ts"] && before["user_settings.ts:user_settings"]);
      assert.deepEqual(await promptPrefix(second), before, `${who} in ${channel}`);
    }
  }
  await check("an admin with an account");
  await db.update(tables.user).set({ email: placeholderEmail((f.makeContext("CPUBLIC").session.auth.current.attributes as Record<string, string>).slackTeamId!, "UOTHER"), emailVerified: false }).where(eq(tables.user.id, userId));
  await check("a member who only uses Slack");
});
