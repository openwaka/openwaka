import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db, tables, webThreadId } from "@waka/db";
import { localDev, routeAuth } from "eve/channels/auth";

import { evalAuth } from "./eval-auth";
import { localEvalWebChat } from "./eval-environment";
import { requireMember } from "./tool-support";

const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", VERCEL: "", VERCEL_ENV: "", VERCEL_TARGET_ENV: "",
  WAKA_MEMBER_EVALS: "1", EVE_DEV: "1", EVE_EVALUATION: "1", WAKA_EVAL_TOKEN: randomUUID() };
const address = "http://127.0.0.1/eve/v1/session";
function memberRequest(id: string, url = address) {
  return new Request(url, { headers: { authorization: `Bearer ${env.WAKA_EVAL_TOKEN}`, "x-waka-eval-member": id } });
}

test("the local eval runner gets the seeded web member and Eve stub permission", async (t) => {
  t.mock.property(process, "env", env);
  const userId = randomUUID(), orgId = randomUUID(), memberId = randomUUID();
  await db.insert(tables.user).values({ id: userId, email: `${userId}@example.test`, name: "Eval" });
  await db.insert(tables.organization).values({ id: orgId, slug: orgId, name: "Eval" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  const caller = await evalAuth(memberRequest(memberId));
  assert.equal(caller?.allowToolStubs, true);
  assert.equal(caller.attributes.webThreadId, webThreadId(memberId));
  assert.equal(localEvalWebChat(caller.attributes, env), true);
  assert.deepEqual(await requireMember({ current: caller }), { orgId, userId, memberId });
  assert.equal(await evalAuth(new Request(address)), null);
  assert.equal(await evalAuth(memberRequest(memberId, "https://example.test")), null);
});

for (const [name, overrides] of Object.entries({
  production: { VERCEL_ENV: "production" }, preview: { VERCEL_ENV: "preview" }, vercel: { VERCEL: "1" },
  "production build": { NODE_ENV: "production" as const }, "flag absent": { WAKA_MEMBER_EVALS: undefined },
  "outside eve dev": { EVE_DEV: "" }, "outside an eval run": { EVE_EVALUATION: "" },
})) {
  test(`eval member and stub grant are disabled: ${name}`, async (t) => {
    t.mock.property(process, "env", { ...env, ...overrides });
    assert.equal(localEvalWebChat({ evalWebChat: "1" }, { ...env, ...overrides }), false);
    const request = memberRequest("unavailable");
    assert.equal(await evalAuth(request), null);
    const result = await routeAuth(request, [evalAuth, localDev()]);
    if (!(result instanceof Response)) {
      assert.notEqual(result.authenticator, "waka-web");
      assert.ok(!("allowToolStubs" in result));
    }
  });
}
