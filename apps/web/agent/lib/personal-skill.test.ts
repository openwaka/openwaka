import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db, readSkillReads, validateSkillFile } from "@waka/db";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { PERSONAL_SKILL_LIMIT, PERSONAL_SKILL_PATH, personalFiles, readPersonalSkill } from "../../lib/api/personal-skill";
import instructions from "../instructions/personal-skill";
import tools from "../tools/update_personal_skill";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { markExternalSlackTurn } from "./slack-external-review";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
const guide = dynamicEvaluate(instructions);
const available = dynamicEvaluate(tools);
after(() => db.$client.end());

test("a verified sender learns once, reads without counting and cannot target anyone else", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("CROOM");
  const actor = { organizationId: f.orgId, userId: f.userId };
  const blobs = workspaceBlobStore();
  assert.deepEqual(await readPersonalSkill(actor, blobs), { exists: false });
  const { update_personal_skill: tool } = await available(ctx);
  assert.equal(tool.availableInSubagents, false);
  assert.equal(tool.approval, undefined);
  const events = captureProductEvents(t);
  const preference = "Put decisions first.";
  await assert.rejects(tool.execute({ preference, userId: "other" }, ctx), /Invalid tool/);
  for (let i = 0; i < 2; i++) assert.deepEqual(await tool.execute({ preference }, ctx), { saved: true });
  const saved = await events.next();
  assert.equal(saved.event, "waka_skill_state_changed");
  assert.equal(saved.properties.source_kind, "personal");
  assert.equal(saved.properties.action, "save");
  assert.equal(saved.distinct_id, f.userId);
  assert.doesNotMatch(JSON.stringify(saved), /decisions|about-you|SKILL.md/);
  const fs = personalFiles(actor, blobs);
  const source = await fs.readFile(PERSONAL_SKILL_PATH);
  const parsed = validateSkillFile(source, "about-you");
  assert.ok(parsed.ok);
  assert.equal(parsed.body.trim(), "- " + preference);
  const web = f.makeContext("CROOM");
  web.session.auth.current = memberAuth("waka-web", f);
  for (const room of [web, f.makeContext("DDM"), f.makeContext("CROOM")]) {
    assert.ok((await guide(room)).content.includes(preference));
  }
  assert.equal((await readSkillReads(blobs.objects(), f.orgId, "about-you")).count, 0);
  await fs.writeFile(PERSONAL_SKILL_PATH, source.padEnd(PERSONAL_SKILL_LIMIT, "a"));
  await assert.rejects(tool.execute({ preference: "Brief." }, ctx), /full/);
  assert.equal((await fs.readFile(PERSONAL_SKILL_PATH)).length, PERSONAL_SKILL_LIMIT);
  await fs.writeFile(PERSONAL_SKILL_PATH, source.replace("about-you", "another"));
  assert.deepEqual(await readPersonalSkill(actor, blobs), { exists: false });
  await assert.rejects(tool.execute({ preference }, ctx), /Invalid About you/);
  await events.none();
});

test("personal instructions and writes require an interactive internal audience even after tool discovery", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("CPUBLIC");
  const { update_personal_skill: tool } = await available(ctx);
  const denied = async (context: unknown) => {
    assert.equal(await guide(context), null);
    assert.equal(await available(context), null);
    await assert.rejects(tool.execute({ preference: "Do not store" }, context), /verified internal/);
  };
  for (const flag of ["guest", "senderGuest", "external", "unavailable"] as const) {
    f.room[flag] = true;
    await denied(f.makeContext("CPUBLIC"));
    await assert.rejects(tool.execute({ preference: "Changed audience" }, ctx), /verified internal/);
    f.room[flag] = false;
  }
  for (const visibility of ["org", "personal"] as const) {
    await denied((await scheduledToolsContext(f, "web", visibility)).ctx);
  }
  const intro = f.makeContext("CROOM");
  intro.session.auth.current = memberAuth("waka-web", f, { webIntroduction: "true" });
  await denied(intro);
  const reviewed = f.makeContext("CROOM");
  await markExternalSlackTurn(f.orgId, reviewed.session.id, reviewed.turn.id, f.userId);
  await denied(reviewed);
  const wrong = f.makeContext("CROOM");
  wrong.session.auth.current = memberAuth("waka-web", { ...f, memberId: "revoked" });
  await denied(wrong);
  assert.deepEqual(await readPersonalSkill({ organizationId: f.orgId, userId: f.userId }, workspaceBlobStore()), { exists: false });
});
