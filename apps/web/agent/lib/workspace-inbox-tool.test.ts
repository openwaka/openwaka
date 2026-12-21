import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db, listWorkspaceInboxSenders, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { inferApprovalLocale } from "../../lib/approval-copy";
import inbox from "../tools/workspace_inbox";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const tools = dynamicEvaluate(inbox);
after(() => db.$client.end());

test("only the requesting admin can approve and execute the exact pinned inbox change once", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("CROOM");
  const principal = memberAuth("waka-web", f);
  ctx.session.auth.current = ctx.session.auth.initiator = principal;
  const { workspace_inbox_status: read, update_workspace_inbox_senders: edit } = await tools(ctx);
  const { approval } = edit;
  const role = (role: string) => db.update(tables.member).set({ role }).where(eq(tables.member.id, f.memberId));
  const input = { action: "add", pattern: "Acme.com", language: "zh" };
  function card(toolInput = input) {
    const callId = randomUUID();
    return {
      open: () => approval.request({ ...ctx, callId, toolInput }),
      prompt: () => approval.prompt({ callId }),
      respond: (who = principal, decision = "approve", value = toolInput) => approval.response({
        session: ctx.session, request: { callId, principal, toolInput: value }, response: { principal: who, decision },
      }),
      execute: (value = toolInput) => edit.execute(value, { ...ctx, callId, approval: { responder: principal } }),
    };
  }
  assert.equal((await read.execute({}, ctx)).canManage, false);
  assert.match((await card().open()).reason, /admin/);
  await assert.rejects(card().execute(), /admin/);
  await role("admin");
  await contextStorage.run(new ContextContainer(), async () => {
    const review = card();
    assert.equal(await review.open(), "user-approval");
    assert.match(review.prompt(), /acme\.com/);
    assert.equal((await review.respond({ ...principal, principalId: randomUUID() })).status, "rejected");
    assert.equal((await review.respond(principal, "approve", { ...input, pattern: "other.com" })).status, "rejected");
    await role("member");
    assert.equal((await review.respond()).status, "rejected");
    await role("admin");
    assert.equal((await review.respond()).status, "allowed");
    await role("member");
    await assert.rejects(review.execute(), /admin/);
    await role("admin");
    await assert.rejects(review.execute({ ...input, action: "remove" }), /new inbox approval/);
    await assert.rejects(edit.execute(input, ctx), /approval/);
    const forged = card();
    await forged.open();
    await assert.rejects(forged.execute(), /new inbox approval/);
    assert.deepEqual(await listWorkspaceInboxSenders(f.orgId), []);
    for (const language of ["en", "zh", "de", "pt-BR"]) {
      const deny = card({ ...input, language });
      assert.equal(await deny.open(), "user-approval");
      assert.equal(inferApprovalLocale(deny.prompt(), language === "en" ? "de" : "en"), language);
      assert.equal((await deny.respond(principal, "deny")).status, "allowed");
      await assert.rejects(deny.execute(), /new inbox approval/);
    }
    const add = card();
    await add.open();
    assert.equal((await add.respond()).status, "allowed");
    await assert.rejects(add.execute({ ...input, pattern: "other.com" }), /new inbox approval/);
    for (const action of ["add", "remove"]) {
      const valid = card({ ...input, action });
      await valid.open();
      assert.equal((await valid.respond()).status, "allowed");
      assert.equal((await valid.execute()).changed, true);
      await assert.rejects(valid.execute(), /new inbox approval/);
      assert.deepEqual((await read.execute({}, ctx)).senders, action === "add" ? [{ pattern: "acme.com", kind: "domain" }] : []);
    }
  });
});

test("external, guest, unverified and scheduled sessions cannot read or change inbox permissions", async t => {
  const f = await slackWorkspace(t);
  for (const visibility of ["org", "personal"] as const) assert.equal(await tools((await scheduledToolsContext(f, "web", visibility)).ctx), null);
  const ctx = f.makeContext("CINTERNAL");
  const active = await tools(ctx);
  f.room.external = true;
  assert.equal(await tools(f.makeContext("CEXTERNAL")), null);
  await assert.rejects(active.workspace_inbox_status.execute({}, ctx), /verified internal/);
  await assert.rejects(active.update_workspace_inbox_senders.execute({}, ctx), /verified internal/);
  f.room.external = false;
  f.room.guest = true;
  assert.equal(await tools(f.makeContext("CGUEST")), null);
  f.room.guest = false;
  f.room.unavailable = true;
  assert.equal(await tools(f.makeContext("CUNKNOWN")), null);
});
