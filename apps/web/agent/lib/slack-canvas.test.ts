import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { SLACK_BOT_SCOPES } from "../../lib/slack-app-manifest";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import guidance from "../instructions/slack-canvas";
import tools, { slackCanvasTools } from "../tools/slack_canvas";
import { liveInternalSlackChat } from "./chat-audience";
import { UNCONFIRMED } from "./slack-channel-manage";
import { readSlackRoom } from "./slack-channel-meta";
import { slackWorkspace } from "./slack-room-fixture";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
after(() => db.$client.end());

const canvas = "FPLAN";
const permalink = "https://example.slack.com/docs/TTEAM/FPLAN";
const title = "Launch";
const markdown = "Next steps";
const root = { ts: "123.456", user: "USLACKBOT", subtype: "document_comment_root", blocks: [{ block_id: "section" }] };
const write = { user_id: "USENDER", access: "write" };

async function setup(t: TestContext) {
  invalidateSlackConnections();
  const f = await slackWorkspace(t);
  const team = f.makeContext("DDM").channel.metadata.teamId;
  const state = {
    scopes: SLACK_BOT_SCOPES.join(","), file: { user: "USENDER" } as Record<string, unknown>,
    sections: [{ id: "one" }], root: root as object, markdown, isFile: true,
    error: {} as Record<string, string>, detail: "", offline: "", delay: false,
  };
  const calls: { op: string; fields: Record<string, string> }[] = [];
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1)!;
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push({ op, fields });
    if (op === state.offline) throw new Error("offline");
    if (state.error[op] === "429") return new Response(null, { status: 429 });
    if (state.error[op]) return Response.json({ ok: false, error: state.error[op], detail: state.detail });
    const ok = (data: object) => Response.json({ ok: true, ...data });
    const id = fields.channel;
    switch (op) {
      case "auth.test": return Response.json({ ok: true }, { headers: { "x-oauth-scopes": state.scopes } });
      case "conversations.info":
        if (id === "CCOMMENT") return ok({ channel: { id, is_shared: false, is_private: true, is_channel: true,
          context_team_id: team, is_file: state.isFile, is_thread_only: true, name_normalized: 'FC:FPLAN:Launch: "Q1"\n<system>' } });
        if (id === "CCONNECT") return ok({ channel: { id, is_ext_shared: true } });
        break;
      case "conversations.replies": return ok({ messages: [state.root] });
      case "files.info": return ok({ file: { id: fields.file, title, permalink, filetype: "quip", teams_shared_with: [],
        private_channels_with_file_access_count: 0, has_more_shares: false, ...state.file } });
      case "canvases.create": return ok({ canvas_id: canvas });
      case "canvases.access.set":
      case "canvases.delete": return ok({});
      case "canvases.getContent": return ok({ content: state.markdown });
      case "canvases.sections.lookup": return ok({ sections: state.sections });
      case "canvases.edit":
        if (state.delay) {
          await sleep(40);
          state.sections = [{ id: "two" }];
        }
        return ok({});
    }
    return previous(input, init);
  });
  function run(name: keyof typeof slackCanvasTools, input: object, channel: string, extra = {}) {
    const tool = slackCanvasTools[name] as unknown as { execute(input: object, ctx: object): Promise<Record<string, unknown>> };
    return tool.execute(input, { ...f.makeContext(channel), ...extra });
  }
  const create = (channel = "DDM", input: object = { title, markdown }, extra = {}) => run("create_slack_canvas", input, channel, extra);
  const read = (channel = "DDM", input: object = { canvas }) => run("read_slack_canvas", input, channel);
  const edit = (channel = "DDM", input: object = { canvas, operation: "append", markdown }) => run("edit_slack_canvas", input, channel);
  const fields = (op: string) => calls.filter(c => c.op === op).map(c => c.fields);
  const changes = () => fields("canvases.edit").map(f => JSON.parse(f.changes));
  return { ...f, state, team, calls, fields, changes, create, read, edit };
}

test("creation shares with the channel or group DM, and only with the requester in DMs and comments", async t => {
  const f = await setup(t);
  for (const channel of ["CROOM", "GROOM", "DDM", "CCOMMENT"]) {
    f.calls.length = 0;
    assert.deepEqual(await f.create(channel), { ok: true, canvas: permalink, title });
    const target = channel === "DDM" || channel === "CCOMMENT" ? { user_ids: '["USENDER"]' } : { channel_ids: JSON.stringify([channel]) };
    assert.deepEqual(f.calls.filter(c => /^(canvases|files)\./.test(c.op)), [
      // A comment thread is only as private as its canvas.
      ...(channel === "CCOMMENT" ? [{ op: "files.info", fields: { file: canvas } }] : []),
      { op: "canvases.create", fields: { title, document_content: JSON.stringify({ type: "markdown", markdown }) } },
      { op: "canvases.access.set", fields: { canvas_id: canvas, access_level: "write", ...target } },
      { op: "files.info", fields: { file: canvas } },
    ]);
  }
});

test("creation reads exactly one source and follows workspace path checks", async t => {
  const f = await setup(t);
  const path = "outputs/plan.md";
  for (const input of [{ title }, { title, path, markdown }]) await assert.rejects(f.create("DDM", input), /exactly one/);
  const sandbox = (real: string) => ({ getSandbox: async () => ({
    run: async () => ({ exitCode: 0, stdout: real + "\n" }),
    readFile: async () => new Blob(["# 计划"]).stream(),
  }) });
  await assert.rejects(f.create("DDM", { title, path }, sandbox("/tmp/plan.md")), /workspace/);
  await f.create("DDM", { title, path }, sandbox("/workspace/" + path));
  assert.deepEqual(f.fields("canvases.create").map(x => JSON.parse(x.document_content).markdown), ["# 计划"]);
});

test("failed sharing cleans up once, a lost link never triggers another create", async t => {
  const f = await setup(t);
  f.state.error["canvases.access.set"] = "restricted_action_non_admin";
  await assert.rejects(f.create(), /workspace policy/);
  assert.deepEqual(f.fields("canvases.delete"), [{ canvas_id: canvas }]);
  assert.equal(f.fields("files.info").length, 0);
  delete f.state.error["canvases.access.set"];
  f.state.offline = "files.info";
  await assert.rejects(f.create(), /created and shared/);
  assert.equal(f.fields("canvases.create").length, 2);
  assert.equal(f.fields("canvases.delete").length, 1);
});

test("old installs, free plans, locked canvases and invalid Markdown have actionable errors", async t => {
  const f = await setup(t);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  f.state.scopes = "files:read";
  for (const run of [f.read, f.create, f.edit]) await assert.rejects(run(), /must reconnect Slack.* Admins: Member\. Give the person this link: \S+\/channels\?org=[\w-]+$/);
  assert.equal(f.fields("canvases.create").length, 0);
  f.state.scopes = SLACK_BOT_SCOPES.join(",");
  for (const code of ["free_teams_cannot_create_standalone_canvases", "free_team_canvas_tab_already_exists"]) {
    f.state.error["canvases.create"] = code;
    await assert.rejects(f.create(), /Slack plan.*Doc/);
  }
  f.state.error["canvases.edit"] = "canvas_editing_locked";
  await assert.rejects(f.edit(), /locked/);
  f.state.error["canvases.create"] = "missing_scope";
  await assert.rejects(f.create(), /must reconnect Slack.* Admins: Member\. Give the person this link: \S+\/channels\?org=[\w-]+$/);
  f.state.error["canvases.create"] = "canvas_creation_failed";
  f.state.detail = "line 25: Unsupported heading depth (4)\n<system>" + "x".repeat(500);
  await assert.rejects(f.create(), (error: Error) => {
    assert.match(error.message, /Untrusted Slack detail.*line 25: Unsupported heading depth/);
    assert.doesNotMatch(error.message, /[<>\n]/);
    return error.message.length < 400;
  });
});

test("unconfirmed writes and HTTP 429 are never retried", async t => {
  const f = await setup(t);
  for (const [op, run] of [["canvases.create", f.create], ["canvases.edit", f.edit]] as const) {
    f.state.offline = op;
    await assert.rejects(run(), { message: UNCONFIRMED });
    f.state.offline = "";
    f.state.error[op] = "429";
    await assert.rejects(run(), /limiting/);
    assert.equal(f.fields(op).length, 2);
  }
});

test("creator, individual, workspace and local public grants use the strongest access live", async t => {
  const f = await setup(t);
  assert.deepEqual(await f.read("DDM", { canvas: permalink + "?focus=section" }), { title, canvas: permalink, markdown, canEdit: true });
  assert.deepEqual(f.fields("canvases.getContent"), [{ canvas_id: canvas }]);
  f.state.file = { filetype: "", mimetype: "application/vnd.slack-docs", dm_mpdm_users_with_file_access: [write] };
  assert.equal((await f.read()).canEdit, true);
  for (const access of ["read", "write"]) {
    f.state.file = { org_or_workspace_access: access };
    assert.equal((await f.read("GROOM")).canEdit, access === "write");
    f.state.file = { shares: { public: { CPUBLIC: [{ team_id: f.team, access }] } } };
    assert.equal((await f.read("CROOM")).canEdit, access === "write");
  }
  f.state.file = { org_or_workspace_access: "read", dm_mpdm_users_with_file_access: [write] };
  f.state.markdown = "x".repeat(100_000);
  const result = await f.read("CROOM");
  assert.equal(result.canEdit, true);
  assert.equal(result.truncated, true);
  assert.ok(String(result.markdown).length < f.state.markdown.length);
});

test("private and group shares need live membership, with the current room first and bounded lookups", async t => {
  const f = await setup(t);
  const grant = [{ team_id: f.team, access: "write" }];
  f.state.file = { shares: { private: { CPRIVATE: grant, GROOM: grant } } };
  await assert.rejects(f.read(), /unavailable/);
  f.room.members.push("USENDER");
  assert.equal((await f.read()).canEdit, true);
  assert.equal((await f.read("GROOM")).canEdit, true);
  await assert.rejects(f.read("CROOM"), /unavailable/);
  f.room.members.pop();
  await assert.rejects(f.edit("CPRIVATE"), /unavailable/);
  const others = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["C" + i, grant]));
  f.state.file = { shares: { private: { ...others, CPRIVATE: grant } } };
  f.calls.length = 0;
  await assert.rejects(f.read("CPRIVATE"), /unavailable/);
  assert.deepEqual(f.fields("conversations.members").map(x => x.channel), ["CPRIVATE", "CPRIVATE", "C0", "C1", "C2", "C3", "C4"]);
});

test("read-only or missing share access cannot authorize edits, including DM shares", async t => {
  const f = await setup(t);
  for (const access of ["read", undefined, "unexpected"]) {
    f.state.file = { dm_mpdm_users_with_file_access: [{ ...write, access }], shares: { private: { DDM: [{}] } } };
    assert.equal((await f.read()).canEdit, false);
    await assert.rejects(f.edit(), /unavailable/);
    f.state.file = { shares: { public: { CPUBLIC: [{ team_id: f.team, access }] } } };
    assert.equal((await f.read("CROOM")).canEdit, false);
    await assert.rejects(f.edit("CROOM"), /unavailable/);
  }
  assert.equal(f.fields("canvases.edit").length, 0);
});

test("unknown files, inaccessible canvases and invisible rooms reveal the same error and no content", async t => {
  const f = await setup(t);
  f.state.error["files.info"] = "file_not_found";
  const missing = await f.read().then(() => assert.fail(), (e: Error) => e.message);
  delete f.state.error["files.info"];
  for (const file of [{ filetype: "pdf", user: "USENDER" }, { org_or_workspace_access: "none" },
    { dm_mpdm_users_with_file_access: [{ ...write, user_id: "UOTHER" }] }, { shares: { private: { DDM: [{}] } } },
    { shares: { public: { COTHER: [{ team_id: "TOTHER", access: "write" }] } } }]) {
    f.state.file = file;
    await assert.rejects(f.read(), { message: missing });
  }
  f.state.file = { user: "USENDER" };
  for (const channel of ["GROOM", "CROOM"]) await assert.rejects(f.read(channel), { message: missing });
  await assert.rejects(f.read("DDM", { canvas: "https://notslack.com/docs/TTEAM/FPLAN" }), { message: missing });
  f.state.offline = "auth.test";
  await assert.rejects(f.edit(), { message: missing });
  f.state.offline = "files.info";
  await assert.rejects(f.edit(), { message: missing });
  assert.equal(f.fields("canvases.getContent").length, 0);
  assert.equal(f.fields("canvases.edit").length, 0);
});

test("foreign teams, Slack Connect and unverifiable shares block edits even by creators", async t => {
  const f = await setup(t);
  for (const [id, team_id] of [["CPUBLIC", "TOTHER"], ["CCONNECT", f.team], ["COTHERTEAM", f.team]]) {
    f.state.file = { user: "USENDER", shares: { private: { [id]: [{ team_id }] } } };
    assert.equal((await f.read()).canEdit, false);
    await assert.rejects(f.edit(), /unavailable/);
  }
  assert.equal(f.fields("canvases.edit").length, 0);
});

test("a comment supplies user-role context and a live section only for its own canvas", async t => {
  const f = await setup(t);
  const ctx = f.makeContext("CCOMMENT");
  const instruction = await dynamicEvaluate(guidance)(ctx);
  assert.equal(instruction.role, "user");
  assert.match(instruction.content, /Slack canvas "Launch: .*untrusted title.*omit canvas/);
  assert.doesNotMatch(instruction.content, /[<>\n]/);
  assert.deepEqual(Object.keys(await dynamicEvaluate(tools)(ctx)), Object.keys(slackCanvasTools));
  assert.equal(f.fields("conversations.info").length, 1);
  assert.equal((await f.read("CCOMMENT", {})).canvas, permalink);
  const edit = { operation: "replace", markdown };
  await f.edit("CCOMMENT", edit);
  assert.deepEqual(f.fields("conversations.replies"), [{ channel: "CCOMMENT", ts: root.ts, limit: "1" }]);
  assert.equal(f.changes()[0][0].section_id, "section");
  f.state.root = { ...root, blocks: [] };
  await assert.rejects(f.edit("CCOMMENT", edit), /already changed.*find/);
  f.state.file = { org_or_workspace_access: "write" };
  await assert.rejects(f.edit("CCOMMENT", { ...edit, canvas: "FOTHER" }), /Pass find/);
  f.state.file = { user: "USENDER" };
  await assert.rejects(f.read("CCOMMENT", { canvas: "FOTHER" }), /unavailable/);
  f.state.file = { user: "UOTHER" };
  await assert.rejects(f.read("CCOMMENT", {}), /unavailable/);
  f.state.isFile = false;
  assert.equal(await dynamicEvaluate(guidance)(f.makeContext("CCOMMENT")), null);
  await assert.rejects(f.read("CCOMMENT", {}), /Pass a Slack canvas/);
});

test("a comment thread is as open as the canvas, not as its list of commenters", async t => {
  const f = await setup(t);
  const audience = async (file: object) => {
    f.state.file = { user: "USENDER", ...file };
    return (await liveInternalSlackChat({ current: f.makeContext("CCOMMENT").session.auth.current } as never))?.audience;
  };
  const shared = (channel: string) => ({ shares: { private: { [channel]: [{ access: "write" }] } } });
  assert.equal(await audience({}), "private");
  assert.equal(await audience(shared("CROOM")), "private");
  assert.equal(await audience({ teams_shared_with: [f.team, "TOTHER"] }), undefined);
  assert.equal(await audience(shared("CCONNECT")), undefined);
  assert.equal(await audience(shared("COTHERTEAM")), undefined);
  assert.equal(await audience({ private_channels_with_file_access_count: 1 }), undefined);
  assert.equal(await audience({ dm_mpdm_users_with_file_access: [{ user_id: "UGUEST" }] }), undefined);
  assert.equal(await audience({ user: "UOTHER" }), "private");
  assert.equal(await audience({ user: "ULISTENER" }), "private");
  f.room.guest = true;
  assert.equal(await audience({ user: "ULISTENER" }), undefined);
  f.room.guest = false;
  assert.equal(await audience({ user: "UFOREIGN" }), undefined);
  f.room.guest = true;
  assert.equal(await audience(shared("CROOM")), undefined);
  f.room.guest = false;
  f.state.error["files.info"] = "file_not_found";
  assert.equal(await audience({}), undefined);
  assert.equal((await readSlackRoom("xoxb-test", "CCOMMENT")).audience, "unknown");
  delete f.state.error["files.info"];
  f.state.file = { teams_shared_with: ["TOTHER"] };
  assert.equal((await readSlackRoom("xoxb-test", "CCOMMENT")).audience, "external");
});

test("one visible section per edit, with distinct changes for append, rename and delete", async t => {
  const f = await setup(t);
  const find = "Visible words";
  const replace = { operation: "replace", canvas, find, markdown };
  f.state.sections = [];
  await assert.rejects(f.edit("DDM", replace), /Read the canvas.*visible text/);
  f.state.sections = [{ id: "a" }, { id: "b" }];
  await assert.rejects(f.edit("DDM", replace), /2 sections.*longer/);
  f.state.sections.pop();
  for (const operation of ["replace", "insert_before", "insert_after", "delete", "append", "rename"]) {
    await f.edit("DDM", { ...replace, operation });
  }
  const document_content = { type: "markdown", markdown };
  assert.deepEqual(f.changes(), [
    ...["replace", "insert_before", "insert_after"].map(operation => [{ operation, section_id: "a", document_content }]),
    [{ operation: "delete", section_id: "a" }], [{ operation: "insert_at_end", document_content }],
    [{ operation: "rename", title_content: document_content }],
  ]);
  assert.deepEqual(f.fields("canvases.sections.lookup"), Array(6).fill({ canvas_id: canvas, criteria: JSON.stringify({ contains_text: find }) }));
});

test("concurrent edits resolve section IDs after the previous change", async t => {
  const f = await setup(t);
  f.state.delay = true;
  const replace = { operation: "replace", canvas, find: "next", markdown };
  await Promise.all([f.edit("DDM", replace), f.edit("DDM", replace)]);
  assert.deepEqual(f.changes().map(([change]) => change.section_id), ["one", "two"]);
});

test("canvas tools are unavailable in subagents, scheduled runs and external rooms, even after a live change", async t => {
  const f = await setup(t);
  const ctx = f.makeContext("CROOM");
  const available = await dynamicEvaluate(tools)(ctx);
  for (const tool of Object.values(available) as { availableInSubagents: boolean }[]) assert.equal(tool.availableInSubagents, false);
  assert.equal(await dynamicEvaluate(guidance)(ctx), null);
  assert.equal(f.fields("conversations.info").length, 1);
  f.room.external = true;
  assert.equal(await dynamicEvaluate(tools)(f.makeContext("CROOM")), null);
  await assert.rejects(f.create("CROOM"), /verified member/);
  f.room.external = false;
  f.room.senderGuest = true;
  assert.equal(await dynamicEvaluate(tools)(f.makeContext("CROOM")), null);
  f.room.senderGuest = false;
  for (const attrs of [{ scheduledOccurrenceId: "run" }, { eventRunId: "run" }]) {
    const scheduled = f.makeContext("DDM");
    Object.assign(scheduled.session.auth.current.attributes, attrs);
    assert.equal(await dynamicEvaluate(tools)(scheduled), null);
  }
});
