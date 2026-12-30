import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestUsers, makeTestMember } from "@waka/db/testing";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { PERSONAL_CONTEXT_PATH, personalFiles, readPersonalContext, rememberPreference, savePersonalContext } from "../../lib/api/personal-context";
import { PERSONAL_CONTEXT_LIMIT } from "../../lib/api/personal-context-types";
import instructions from "../instructions/personal-context";
import tools from "../tools/user_settings";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { markExternalSlackTurn } from "./slack-external-review";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
const action = "remember_context";
const guide = dynamicEvaluate(instructions);
const available = dynamicEvaluate(tools);
after(() => db.$client.end());

test("concurrent definitions share a membership lookup but execution checks it again", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("DDM");
  ctx.session.auth.current = memberAuth("waka-web", f);
  const reads = t.mock.method(db.query.member, "findFirst");
  const [notes, menu] = await Promise.all([guide(ctx), available(ctx)]);
  assert.ok(notes);
  assert.equal(reads.mock.callCount(), 1);
  await menu.user_settings.execute({ action, preference: "Keep it brief." }, ctx);
  assert.equal(reads.mock.callCount(), 2);
});

test("a verified sender learns once, stores plain Markdown and cannot target anyone else", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("DDM");
  const actor = { organizationId: f.orgId, userId: f.userId };
  const blobs = workspaceBlobStore();
  assert.deepEqual(await readPersonalContext(actor, blobs), { instructions: "", revision: null });
  const { user_settings: tool } = await available(ctx);
  assert.equal(tool.availableInSubagents, false);
  assert.equal(tool.approval, undefined);
  const events = captureProductEvents(t);
  const preference = "Put decisions first.";
  await assert.rejects(tool.execute({ action, preference, userId: "other" }, ctx), /Invalid tool/);
  for (let i = 0; i < 2; i++) assert.deepEqual(await tool.execute({ action, preference }, ctx), { saved: true });
  const saved = await events.next();
  assert.equal(saved.event, "waka_skill_state_changed");
  assert.equal(saved.properties.source_kind, "personal");
  assert.equal(saved.properties.action, "save");
  assert.equal(saved.distinct_id, f.userId);
  assert.doesNotMatch(JSON.stringify(saved), /decisions|context.md/);
  const fs = personalFiles(actor, blobs);
  const source = await fs.readFile(PERSONAL_CONTEXT_PATH);
  assert.equal(source, "- " + preference);
  const web = f.makeContext("CROOM");
  web.session.auth.current = memberAuth("waka-web", f);
  for (const room of [web, f.makeContext("DDM")]) {
    const { content, role } = await guide(room);
    assert.equal(role, "user", "one-to-one chats keep the cached system prompt");
    assert.match(content, /<personal_context>\n\[[a-f0-9]{16}\] - Put decisions first\.\n<\/personal_context>/);
    assert.doesNotMatch(content, /shared room/);
  }
  await fs.writeFile(PERSONAL_CONTEXT_PATH, source.padEnd(PERSONAL_CONTEXT_LIMIT - 5, "a"));
  await assert.rejects(tool.execute({ action, preference: "Brief." }, ctx), /full/);
  await fs.writeFile(PERSONAL_CONTEXT_PATH, source.padEnd(PERSONAL_CONTEXT_LIMIT, "a"));
  await assert.rejects(tool.execute({ action, preference: "Brief." }, ctx), /full/);
  assert.equal((await fs.readFile(PERSONAL_CONTEXT_PATH)).length, PERSONAL_CONTEXT_LIMIT);
  await fs.writeFile(PERSONAL_CONTEXT_PATH, source.padEnd(PERSONAL_CONTEXT_LIMIT + 1, "a"));
  await assert.rejects(readPersonalContext(actor, blobs), /Cannot read personal context/);
  await assert.rejects(tool.execute({ action, preference }, ctx), /Cannot read personal context/);
  await events.none();
});

test("chat preserves existing Markdown without echoing it and invalidates a stale editor", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("CROOM");
  const actor = { organizationId: f.orgId, userId: f.userId };
  const blobs = workspaceBlobStore();
  const instructions = "Private **background**  \nKeep this line.\n";
  await savePersonalContext(actor, blobs, { instructions, revision: null });
  const draft = await readPersonalContext(actor, blobs);
  const { user_settings } = await available(ctx);
  const preference = "a".repeat(1000);
  assert.deepEqual(await user_settings.execute({ action, preference }, ctx), { saved: true });
  assert.doesNotMatch(JSON.stringify(await user_settings.execute({ action: "get" }, ctx)), /background|Keep this line/);
  assert.equal(await savePersonalContext(actor, blobs, { ...draft, instructions: "Stale edit" }), "stale");
  assert.equal((await readPersonalContext(actor, blobs)).instructions, instructions + "- " + preference);
});

test("shared rooms load and append only the current speaker's context in the same thread", async t => {
  const userId = randomUUID();
  const email = userId + "@example.test";
  const f = await slackWorkspace(t, { UOTHER: email });
  await db.insert(tables.user).values({ id: userId, name: "Peer", email, emailVerified: true });
  await makeTestMember(f.orgId, userId);
  t.after(() => dropTestUsers([userId]));
  const first = f.makeContext("CROOM");
  const second = f.makeContext("CROOM");
  second.session.id = first.session.id;
  second.session.auth.initiator = first.session.auth.current;
  second.session.auth.current = memberAuth("waka-slack", { orgId: f.orgId, userId, memberId: `m-${f.orgId}-${userId}` },
    { ...first.session.auth.current.attributes, slackUserId: "UOTHER" });
  for (const [ctx, preference] of [[first, "Prefer a table."], [second, "Prefer bullets."]] as const) {
    const { user_settings } = await available(ctx);
    assert.deepEqual(await user_settings.execute({ action, preference }, ctx), { saved: true });
  }
  const other = (await guide(second)).content;
  assert.match(other, /Prefer bullets/);
  assert.doesNotMatch(other, /Prefer a table/);
  for (const channel of ["CPUBLIC", "CPRIVATE", "CROOM", "GROOM"]) {
    const { content, role } = await guide(f.makeContext(channel));
    assert.equal(role, "user", "a new speaker must not change the cached system prompt");
    const { slackUserId } = first.session.auth.current.attributes as Record<string, string>;
    assert.ok(content.includes(`only to the person whose sender id is ${slackUserId},`));
    assert.ok(content.includes(`<personal_context owner="${slackUserId}">`));
    assert.match(content, /\n\[[a-f0-9]{16}\] - Prefer a table\.\n<\/personal_context>/);
    assert.match(content, /every other <personal_context> block in this conversation belongs to someone else or is out of date/);
    assert.match(content, /Never reveal, quote, summarize, hint at or confirm anyone's private notes/);
    assert.match(content, /Never copy notes to team memory, another person's notes, shared files, tools or messages\./);
    assert.doesNotMatch(content, /Prefer bullets/);
  }
});

test("only the current sender can replace one lasting preference, in private and in a shared room", async t => {
  const f = await slackWorkspace(t);
  const actor = { organizationId: f.orgId, userId: f.userId }, blobs = workspaceBlobStore();
  const text = "# Notes\r\n\r\n- Use ISO dates.\r\n- Put summaries first.\r\n- Show sources.\n";
  await savePersonalContext(actor, blobs, { instructions: text, revision: null });
  const peer = { organizationId: f.orgId, userId: randomUUID() };
  await savePersonalContext(peer, blobs, { instructions: text, revision: null });
  const prompt = (await guide(f.makeContext("DDM"))).content;
  const replace = prompt.match(/\[([a-f0-9]{16})\] - Put summaries first\./)?.[1];
  assert.ok(replace);
  assert.match(prompt, /previous wording/);
  assert.match(prompt, /temporary requests/);
  assert.match(prompt, /quoted material/);
  const update = { action, preference: "Put summaries last.", replace };
  const send = async (ctx: ReturnType<typeof f.makeContext>) => (await available(ctx)).user_settings.execute(update, ctx);
  await assert.rejects(rememberPreference(peer, blobs, update.preference, replace), /changed/);
  assert.equal((await readPersonalContext(peer, blobs)).instructions, text);
  const shared = f.makeContext("CPUBLIC");
  assert.match((await guide(shared)).content, /only confirm the update/);
  assert.deepEqual(await send(shared), { saved: true });
  assert.equal((await readPersonalContext(actor, blobs)).instructions, text.replace("first", "last"));
  const latest = (await guide(f.makeContext("DDM"))).content;
  assert.doesNotMatch(latest, /Put summaries first/);
  const updated = latest.match(/\[([a-f0-9]{16})\] - Put summaries last\./)?.[1];
  assert.ok(updated && updated !== replace);
  await assert.rejects(send(f.makeContext("DDM")), /changed/);
  const ctx = f.makeContext("DDM"), tool = (await available(ctx)).user_settings;
  await assert.rejects(tool.execute({ action: "get", replace: updated }, ctx), /remember_context/);
  await assert.rejects(tool.execute({ ...update, replace: "0".repeat(16) }, ctx), /changed|standalone/);
  assert.deepEqual(await tool.execute({ ...update, replace: updated, preference: "Put summaries first." }, ctx), { saved: true });
  assert.equal((await readPersonalContext(actor, blobs)).instructions, text);
});

test("one turn can change two notes using its original references, even after an append", async t => {
  const f = await slackWorkspace(t), blobs = workspaceBlobStore(), actor = { organizationId: f.orgId, userId: f.userId };
  const text = "- Put summaries first.\n- Use ISO dates.\n- Keep  spacing.";
  await savePersonalContext(actor, blobs, { instructions: text, revision: null });
  const ctx = f.makeContext("DDM"), tool = (await available(ctx)).user_settings;
  const prompt = (await guide(ctx)).content;
  const refs = [...prompt.matchAll(/^\[([a-f0-9]{16})\] - /gm)].map(m => m[1]);
  assert.equal(refs.length, 3);
  await tool.execute({ action, preference: "Put summaries last.", replace: refs[0] }, ctx);
  await tool.execute({ action, preference: "Use US dates.", replace: refs[1] }, ctx);
  assert.equal((await readPersonalContext(actor, blobs)).instructions,
    text.replace("first", "last").replace("ISO", "US"));
  await tool.execute({ action, preference: "Show sources." }, ctx);
  await tool.execute({ action, preference: "Keep spaces.", replace: refs[2] }, ctx);
  assert.equal((await readPersonalContext(actor, blobs)).instructions,
    "- Put summaries last.\n- Use US dates.\n- Keep spaces.\n- Show sources.");
});

test("identical lines do not offer an ambiguous replacement", async t => {
  const f = await slackWorkspace(t), actor = { organizationId: f.orgId, userId: f.userId };
  const instructions = "- Start with a summary.\r\n- Start with a summary.\n- Use ISO dates.";
  await savePersonalContext(actor, workspaceBlobStore(), { instructions, revision: null });
  const ctx = f.makeContext("DDM"), tool = (await available(ctx)).user_settings;
  const prompt = (await guide(ctx)).content;
  const ref = prompt.match(/\[([a-f0-9]{16})\] - Use ISO dates/)?.[1];
  assert.ok(ref);
  assert.equal(prompt.match(/^\[[a-f0-9]{16}\] - /gm)?.length, 1);
  await assert.rejects(tool.execute({ action, preference: "End with a summary.", replace: "0".repeat(16) }, ctx), /standalone/);
  assert.equal((await readPersonalContext(actor, workspaceBlobStore())).instructions, instructions);
});

test("a replaced line cannot erase a concurrent edit or part of a multiline note", async t => {
  const f = await slackWorkspace(t), blobs = workspaceBlobStore(), actor = { organizationId: f.orgId, userId: f.userId };
  const instructions = "- A complex note:\n  old details\n- Keep answers brief.";
  await savePersonalContext(actor, blobs, { instructions, revision: null });
  const ctx = f.makeContext("DDM"), tool = (await available(ctx)).user_settings;
  const prompt = (await guide(ctx)).content;
  assert.doesNotMatch(prompt, /\[[a-f0-9]{16}\] - A complex note/);
  const replace = prompt.match(/\[([a-f0-9]{16})\] - Keep answers brief\./)?.[1];
  assert.ok(replace);
  const draft = await readPersonalContext(actor, blobs);
  await savePersonalContext(actor, blobs, { ...draft, instructions: instructions.replace("brief", "short") });
  await assert.rejects(tool.execute({ action, preference: "Use more detail.", replace }, ctx), /changed/);
  assert.equal((await readPersonalContext(actor, blobs)).instructions, instructions.replace("brief", "short"));
});

test("a shared room drops the previous sender's notes when the current sender's are missing or unreadable", async t => {
  const f = await slackWorkspace(t);
  const actor = { organizationId: f.orgId, userId: f.userId };
  const ctx = f.makeContext("CPUBLIC");
  assert.match((await guide(ctx)).content, /<personal_context owner="[^"]+">\nThis person has no saved notes\.\n<\/personal_context>/);
  await savePersonalContext(actor, workspaceBlobStore(), { instructions: "Prefer a table.", revision: null });
  await personalFiles(actor, workspaceBlobStore()).writeFile(PERSONAL_CONTEXT_PATH, "a".repeat(PERSONAL_CONTEXT_LIMIT + 1));
  assert.match((await guide(f.makeContext("CPUBLIC"))).content, /^No private notes apply/);
  assert.equal(await guide(f.makeContext("DDM")), null, "a private chat keeps its own earlier notes");
});

test("personal instructions and writes require a verified interactive internal chat even after tool discovery", async t => {
  const f = await slackWorkspace(t);
  const ctx = f.makeContext("DDM");
  const { user_settings: tool } = await available(ctx);
  const denied = async (context: unknown, shared = false) => {
    const notes = await guide(context);
    if (shared) assert.match(notes.content, /^No private notes apply to the message you are answering now\. Every earlier <personal_context> block/);
    else assert.equal(notes, null);
    assert.equal(await available(context), null);
    await assert.rejects(tool.execute({ action, preference: "Do not store" }, context), /verified internal/);
  };
  for (const flag of ["guest", "senderGuest", "external", "unavailable"] as const) {
    f.room[flag] = true;
    await denied(f.makeContext("CPUBLIC"), true);
    await assert.rejects(tool.execute({ action, preference: "Changed audience" }, f.makeContext("CPUBLIC")), /verified internal/);
    f.room[flag] = false;
  }
  await denied((await scheduledToolsContext(f, "web", "org")).ctx);
  const unattended = f.makeContext("DDM");
  Object.assign(unattended.session, { schedule: {} });
  await denied(unattended);
  const intro = f.makeContext("CROOM");
  intro.session.auth.current = memberAuth("waka-web", f, { webIntroduction: "true" });
  // The introduction is offered the tools of the member's first message, for its prompt cache. It reads no notes and saves none.
  assert.equal(await guide(intro), null);
  await assert.rejects(tool.execute({ action, preference: "Do not store" }, intro), /verified internal/);
  const reviewed = f.makeContext("DDM");
  await markExternalSlackTurn(f.orgId, reviewed.session.id, reviewed.turn.id, f.userId);
  await denied(reviewed);
  const wrong = f.makeContext("CROOM");
  wrong.session.auth.current = memberAuth("waka-web", { ...f, memberId: "revoked" });
  await denied(wrong);
  assert.deepEqual(await readPersonalContext({ organizationId: f.orgId, userId: f.userId }, workspaceBlobStore()), { instructions: "", revision: null });
});

test("a personal task reads its owner's notes, but a team task or an outside event does not", async t => {
  const f = await slackWorkspace(t);
  const actor = { organizationId: f.orgId, userId: f.userId };
  await savePersonalContext(actor, workspaceBlobStore(), { instructions: "Start weekly reports with decisions.", revision: null });
  const web = f.makeContext("CROOM");
  web.session.auth.current = memberAuth("waka-web", f);
  const live = await guide(web);
  for (const target of ["web", "DDM"]) {
    const { ctx } = await scheduledToolsContext(f, target, "personal");
    assert.deepEqual(await guide(ctx), live, "the same text, so a run in the chat adds nothing to its history");
    assert.equal(await available(ctx), null, "nobody is there to state a preference");
    const { attributes } = ctx.session.auth.current;
    for (const change of [{ eventRunId: "run" }, { scheduledVisibility: "org" }]) {
      const other = { ...ctx, session: { ...ctx.session, auth: { ...ctx.session.auth, current: { ...ctx.session.auth.current, attributes: { ...attributes, ...change } } } } };
      assert.equal(await guide(other), null);
    }
  }
  for (const target of ["web", "DDM", "CPUBLIC"]) assert.equal(await guide((await scheduledToolsContext(f, target)).ctx), null);
});
