import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { inferApprovalLocale } from "../../lib/approval-copy";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import workspaceTools from "../tools/workspace_instructions";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const tools = dynamicEvaluate(workspaceTools);
after(() => db.$client.end());

test("members can read the defaults but cannot request or execute an update", async t => {
  const f = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
  const ctx = f.makeContext("CROOM");
  const { workspace_instructions: read, update_workspace_instructions: update } = await tools(ctx);
  const input = { personality: "warm" };
  const decision = await update.approval.request({ session: ctx.session, toolInput: input });
  assert.equal(decision.type, "denied");
  assert.match(decision.reason, /Only a team admin/);
  await assert.rejects(update.execute(input, { ...ctx, approval: {} }), /Only a team admin/);
  assert.deepEqual(await read.execute({}, ctx), { isAdmin: false, personality: "standard", workspaceInstructions: null, maxLength: 4000 });
});

test("only an approved admin update persists and reports field names without content", async t => {
  const f = await slackWorkspace(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  const ctx = f.makeContext("CROOM");
  ctx.session.auth.current = ctx.session.auth.initiator = memberAuth("waka-web", f);
  const events = captureProductEvents(t);
  const { workspace_instructions: read, update_workspace_instructions: update } = await tools(ctx);
  await contextStorage.run(new ContextContainer(), async () => {
    const input = { personality: "warm", workspaceInstructions: "  Private glossary\r\n\r\nKeep terms.  " };
    const request = (toolInput: unknown) => update.approval.request({ session: ctx.session, callId: "a", toolInput });
    for (const invalid of [{}, { language: "en" }, { workspaceInstructions: "📋".repeat(4001) }]) {
      assert.equal((await request(invalid)).type, "denied");
    }
    for (const [language, expected] of Object.entries({ zh: "标准 → 亲切", de: "Standard → Herzlich", "pt-BR": "Padrão → Acolhedor", en: "Standard → Warm" })) {
      assert.equal(await request({ ...input, language }), "user-approval");
      const text = update.approval.prompt({ callId: "a" });
      assert.ok(text.includes(expected));
      assert.equal(inferApprovalLocale(text + "\n团队", "de"), language);
      assert.ok(text.includes("Private glossary\n\nKeep terms."));
    }
    const principal = ctx.session.auth.current;
    assert.equal(update.approval.response({ request: { principal }, response: { principal: { ...principal, principalId: "other" } } }).status, "rejected");
    assert.equal((await events.next()).event, "waka_approval_action_failed");
    await assert.rejects(update.execute(input, ctx), /approval/);
    assert.equal((await read.execute({}, ctx)).workspaceInstructions, null);
    const approved = { ...ctx, callId: "a", approval: {} };
    assert.ok((await update.execute(input, approved)).ok);
    assert.deepEqual(await read.execute({}, ctx), { isAdmin: true, personality: "warm", workspaceInstructions: "Private glossary\n\nKeep terms.", maxLength: 4000 });
    const saved = [await events.next(), await events.next()];
    assert.ok(saved.every(event => event.event === "waka_preference_changed"));
    assert.deepEqual(saved.map(event => event.properties.setting_class).sort(), ["personality", "workspaceInstructions"]);
    assert.ok(saved.every(event => event.properties.org_id === f.orgId && event.distinct_id === f.userId));
    assert.doesNotMatch(JSON.stringify(saved), /Private glossary|warm/);
    delete process.env.POSTHOG_KEY;
    const clear = { workspaceInstructions: null, language: "en" };
    assert.equal(await request(clear), "user-approval");
    assert.match(update.approval.prompt({ callId: "a" }), /Clear instructions/);
    await update.execute(clear, approved);
    assert.equal((await read.execute({}, ctx)).personality, "warm");
    assert.equal((await read.execute({}, ctx)).workspaceInstructions, null);
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
    await assert.rejects(update.execute(input, approved), /Only a team admin/);
    await events.none();
  });
});

test("scheduled runs and rooms with outside or unverified listeners cannot use workspace tools", async t => {
  const f = await slackWorkspace(t);
  assert.equal(await tools((await scheduledToolsContext(f, "web")).ctx), null);
  assert.equal(await tools((await scheduledToolsContext(f, "web", "personal")).ctx), null);
  const ctx = f.makeContext("CROOM");
  const active = await tools(ctx);
  f.room.external = true;
  assert.equal(await tools(f.makeContext("CROOM")), null);
  await assert.rejects(active.workspace_instructions.execute({}, ctx), /verified internal chat/);
  await assert.rejects(active.update_workspace_instructions.execute({ personality: "warm" }, { ...ctx, approval: {} }), /verified internal chat/);
  f.room.external = false;
  f.room.guest = true;
  assert.equal(await tools(f.makeContext("CGUEST")), null);
  f.room.unavailable = true;
  assert.equal(await tools(f.makeContext("CUNKNOWN")), null);
});
