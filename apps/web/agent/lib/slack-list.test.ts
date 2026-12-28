import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db } from "@waka/db";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { SLACK_BOT_SCOPES } from "../../lib/slack-app-manifest";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import tools, { slackListTools } from "../tools/slack_list";
import { UNCONFIRMED } from "./slack-channel-manage";
import { createList, editList, readList } from "./slack-list";
import { slackWorkspace } from "./slack-room-fixture";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
after(() => db.$client.end());

const list = "FPLAN";
const permalink = "https://example.slack.com/lists/TTEAM/FPLAN";
const title = "Launch";
const columns = [
  { name: "Owner", type: "user" }, { name: "Task", type: "text" }, { name: "Count", type: "number" },
  { name: "Due", type: "date" }, { name: "Done", type: "checkbox" }, { name: "Stage", type: "select", choices: ["New", "Ready"] },
  { name: "Page", type: "link" }, { name: "Notes", type: "text" },
];
const schema = columns.map(({ name, type, choices }, i) => ({
  id: "C" + i, key: "key" + i, name, type,
  ...(choices && { options: { choices: choices.map((label, j) => ({ label, value: "V" + j })) } }),
}));
const row = { Owner: "<@UDANA01>", Task: "Send samples", Count: 3, Due: "2027-01-05", Done: false, Stage: "Ready", Page: "https://example.com/" };
const fields = [
  { column_id: "C0", user: ["UDANA01"] },
  { column_id: "C1", rich_text: [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: row.Task }] }] }] },
  { column_id: "C2", number: [3] }, { column_id: "C3", date: [row.Due] }, { column_id: "C4", checkbox: false },
  { column_id: "C5", select: ["V1"] }, { column_id: "C6", link: [{ original_url: row.Page }] },
];

async function setup(t: TestContext) {
  invalidateSlackConnections();
  const f = await slackWorkspace(t);
  const team = f.makeContext("DDM").channel.metadata.teamId;
  const users = [
    { id: "UDANA01", name: "dana", real_name: "Dana Lee" }, { id: "UDANA02", name: "dana2", real_name: "Dana Li" },
    { id: "UGUEST1", name: "guest", is_restricted: true }, { id: "ULISTENER" }, { id: "USENDER" },
  ].map(user => ({ team_id: team, is_restricted: false, profile: { display_name: user.id.startsWith("UDANA") ? "Dana" : user.name }, ...user }));
  const state = {
    scopes: SLACK_BOT_SCOPES.join(","), file: { user: "USENDER" } as object,
    page: { list: { list_metadata: { schema } }, items: [{ id: "R1", fields }] } as object,
    errors: {} as Record<string, string[]>, created: { list_id: list, list_metadata: { schema } } as object,
  };
  const calls: { op: string; body: Record<string, string> }[] = [];
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1)!;
    const body = Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push({ op, body });
    const error = state.errors[op]?.shift();
    if (error === "offline") throw new Error("offline");
    if (error === "429") return new Response(null, { status: 429 });
    if (error) return Response.json({ ok: false, error });
    const ok = (data: object) => Response.json({ ok: true, ...data });
    switch (op) {
      case "auth.test": return Response.json({ ok: true }, { headers: { "x-oauth-scopes": state.scopes } });
      case "files.info": return ok({ file: { id: list, title, permalink, filetype: "list", ...state.file } });
      case "users.list": return ok({ members: users });
      case "users.info":
        if (body.user !== "USENDER") return ok({ user: users.find(u => u.id === body.user) });
        break;
      case "conversations.info":
        if (body.channel === "CCONNECT") return ok({ channel: { id: body.channel, is_ext_shared: true } });
        break;
      case "slackLists.create": return ok(state.created);
      case "slackLists.items.list": return ok(state.page);
      case "slackLists.items.create": return ok({ item: { id: "R2" } });
      case "slackLists.access.set":
      case "slackLists.items.update":
      case "slackLists.items.delete": return ok({});
    }
    return previous(input, init);
  });
  function create(channel = "DDM", input: Parameters<typeof createList>[1] = { title, columns }) {
    const ctx = f.makeContext(channel);
    return createList(ctx.session.auth, input, ctx.abortSignal);
  }
  function read(channel = "DDM", reference = list, cursor?: string) {
    const ctx = f.makeContext(channel);
    return readList(ctx.session.auth, { list: reference, cursor }, ctx.abortSignal);
  }
  function edit(input: Omit<Parameters<typeof editList>[1], "list">, channel = "DDM") {
    const ctx = f.makeContext(channel);
    return editList(ctx.session.auth, { list, ...input }, ctx.abortSignal);
  }
  const bodies = (op: string) => calls.filter(c => c.op === op).map(c => c.body);
  return { ...f, state, team, calls, bodies, create, read, edit };
}

test("a number column shows the decimals its rows need", async t => {
  const f = await setup(t);
  const precision = async (decimals?: number, ...prices: number[]) => {
    f.calls.length = 0;
    await f.create("DDM", { title, columns: [{ name: "Item", type: "text" }, { name: "Price", type: "number", decimals }],
      rows: prices.map(Price => ({ Item: "A", Price })) });
    return JSON.parse(f.bodies("slackLists.create")[0].schema)[1].options.precision;
  };
  assert.deepEqual([await precision(), await precision(undefined, 3, 3.75), await precision(undefined, 0.123456), await precision(2, 3)], [0, 2, 4, 2]);
});

test("creation shares with a channel, group DM or requester before adding typed rows and returning a link", async t => {
  const f = await setup(t);
  for (const channel of ["CROOM", "GROOM", "DDM"]) {
    f.calls.length = 0;
    const result = await f.create(channel, { title, columns, rows: [row] });
    assert.deepEqual(result, { ok: true, title, list: permalink, results: [{ action: "add", index: 1, row: "R2", status: "changed" }] });
    assert.deepEqual(f.calls.map(c => c.op).filter(op => /^(slackLists|files)\./.test(op)),
      ["slackLists.create", "slackLists.access.set", "slackLists.items.create", "files.info"]);
    const target = channel === "DDM" ? { user_ids: '["USENDER"]' } : { channel_ids: JSON.stringify([channel]) };
    assert.deepEqual(f.bodies("slackLists.access.set"), [{ list_id: list, access_level: "write", ...target }]);
    const created = f.bodies("slackLists.create")[0];
    assert.equal(created.name, title);
    const spec = JSON.parse(created.schema);
    assert.deepEqual(spec.filter((c: { is_primary_column?: boolean }) => c.is_primary_column), [spec[1]]);
    assert.equal(spec[0].options.format, "single_entity");
    assert.equal(spec[2].options.precision, 0);
    assert.equal(spec[5].options.format, "single_select");
    assert.equal(spec[5].options.choices[1].label, "Ready");
    assert.deepEqual(JSON.parse(f.bodies("slackLists.items.create")[0].initial_fields), fields);
  }
});

test("sharing failure leaves an empty list, and a missing link never repeats creation", async t => {
  const f = await setup(t);
  f.state.errors["slackLists.access.set"] = ["restricted_action", "offline"];
  await assert.rejects(f.create("CROOM", { title, columns, rows: [row] }), /exists.*not shared.*policy/);
  await assert.rejects(f.create(), /exists.*sharing is unconfirmed/);
  assert.equal(f.bodies("slackLists.items.create").length, 0);
  assert.equal(f.bodies("files.delete").length, 0);
  f.state.errors["files.info"] = ["offline"];
  assert.match((await f.create()).note!, /created and shared/);
  assert.equal(f.bodies("slackLists.create").length, 3);
  f.state.errors["slackLists.items.create"] = ["", "429"];
  const partial = await f.create("DDM", { title, columns, rows: [row, row, row] });
  assert.equal(partial.list, permalink);
  assert.match(partial.note!, /created and shared/);
  assert.deepEqual(partial.results.map(r => r.status), ["changed", "not changed", "not changed"]);
  assert.equal(f.bodies("slackLists.items.create").length, 2);
});

test("reject invalid schemas, stale installs and unavailable plans with actionable guidance", async t => {
  const f = await setup(t);
  for (const bad of [[columns[0]], [columns[1], columns[1]], [columns[1], { name: "Stage", type: "select" }]]) {
    await assert.rejects(f.create("DDM", { title, columns: bad }), /text column|distinct/);
  }
  f.state.scopes = "files:read,lists:read";
  await f.read();
  await assert.rejects(f.create(), /must reconnect Slack.*\/channels\?org=[\w-]+$/);
  assert.equal(f.bodies("slackLists.create").length, 0);
  f.state.scopes = SLACK_BOT_SCOPES.join(",");
  f.state.errors["slackLists.create"] = ["lists_disabled_user_team", "free_team", "missing_scope", "over_column_maximum", "offline"];
  for (const message of [/paid Slack plan.*Doc or a table/, /paid Slack plan/, /must reconnect Slack.*\/channels\?org=[\w-]+$/, /fewer columns/, { message: UNCONFIRMED }]) {
    await assert.rejects(f.create(), message);
  }
  assert.equal(f.bodies("slackLists.create").length, 5);
});

test("read typed values, choice labels, todo fields and plain fallbacks across pages", async t => {
  const f = await setup(t);
  const result = await f.read("DDM", permalink + "?record_id=R1&view=all");
  assert.deepEqual(result.rows, [{ id: "R1", values: row }]);
  assert.deepEqual(result.columns[5], columns[5]);
  assert.equal(result.list, permalink);
  const extra = ["todo_completed", "todo_assignee", "todo_due_date", "custom"].map(type => ({ id: type, name: type, type }));
  f.state.page = { list_metadata: { schema: [...schema, ...extra] }, items: [{ id: "R2", fields: [
    { key: "key1", text: "Test" }, { column_id: "todo_completed", checkbox: true }, { column_id: "todo_assignee", user: ["UDANA01"] },
    { column_id: "todo_due_date", value: row.Due }, { column_id: "custom", text: "Report" },
  ] }], response_metadata: { next_cursor: "next" } };
  const more = await f.read();
  assert.deepEqual(more.rows[0].values, { Task: "Test", todo_completed: true, todo_assignee: row.Owner, todo_due_date: row.Due, custom: "Report" });
  assert.match(more.note!, /More rows/);
  f.state.page = { list: { schema }, items: Array.from({ length: 20 }, (_, i) =>
    ({ id: "R" + i, fields: [{ column_id: "C1", text: "x".repeat(40_000) }, { column_id: "C4", checkbox: false }] })) };
  const last = await f.read("DDM", list, more.cursor!);
  assert.deepEqual(f.bodies("slackLists.items.list").at(-1), { list_id: list, include_list: "true", limit: "20", cursor: "next" });
  assert.equal(last.truncated, true);
  assert.ok(JSON.stringify(last).length < 30_000);
  assert.equal(last.rows.at(-1)?.id, "R19");
  assert.equal(last.rows[0].values.Done, false);
  assert.equal(last.cursor, undefined);
  f.state.page = { items: [], schema: [{ name: "Task" }] };
  await assert.rejects(f.read(), /columns/);
  f.state.file = { user: "USENDER", list_metadata: { schema } };
  assert.deepEqual((await f.read()).rows, []);
});

test("edit by column name with one request per row, including a multi-cell update and removal", async t => {
  const f = await setup(t);
  const changed = await f.edit({ add: [{ Task: "Sample" }], update: [
    { row: "R1", values: { Done: true } }, { row: "R3", values: row },
  ], remove: ["R4"] });
  assert.equal(changed.ok, true);
  assert.deepEqual(changed.results.map(r => r.action), ["add", "update", "update", "remove"]);
  assert.deepEqual(f.bodies("slackLists.items.update").map(b => JSON.parse(b.cells)), [
    [{ row_id: "R1", column_id: "C4", checkbox: true }], fields.map(field => ({ row_id: "R3", ...field })),
  ]);
  assert.deepEqual(f.bodies("slackLists.items.delete"), [{ list_id: list, id: "R4" }]);
});

test("invalid cells reject the entire row, naming valid choices, without writing unsupported types", async t => {
  const f = await setup(t);
  f.state.page = { schema: [...schema, { id: "C9", type: "rating", name: "Score" }], items: [] };
  const bad = await f.edit({ add: [{ Task: "Test", Missing: 1 }, { Stage: "Maybe" }, { Score: 3 }, { Due: "2027-02-29" },
    { Done: "false" }, { Page: "javascript:void(0)" }, { Count: "3" }, {}, Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, i]))] });
  assert.equal(bad.ok, false);
  assert.ok(bad.results.every(r => r.status === "not changed"));
  const reasons = bad.results.map(r => "reason" in r ? r.reason : "");
  assert.match(reasons[0], /Unknown column.*Missing/);
  assert.match(reasons[1], /New, Ready/);
  assert.match(reasons[2], /cannot write.*rating/);
  assert.equal(f.bodies("slackLists.items.create").length, 0);
  await assert.rejects(f.edit({ add: Array(51).fill(row) }), /50/);
  await assert.rejects(f.create("DDM", { title, columns, rows: Array(51).fill(row) }), /50/);
});

test("user fields verify full membership and identify ambiguous names without guessing", async t => {
  const f = await setup(t);
  const result = await f.edit({ add: ["Dana Lee", "@dana2", "UDANA01", "<@UDANA01>", "Dana", "guest", "<@UGUEST1>"].map(Owner => ({ Owner })) });
  assert.deepEqual(f.bodies("slackLists.items.create").map(b => JSON.parse(b.initial_fields)[0].user[0]),
    ["UDANA01", "UDANA02", "UDANA01", "UDANA01"]);
  assert.match(JSON.stringify(result.results[4]), /Several people.*@dana.*@dana2/);
  assert.ok(result.results.slice(5).every(r => r.status === "not changed"));
  assert.equal(f.bodies("users.list").length, 1);
});

test("rate limits and lost responses stop the batch without replay or duplicate rows", async t => {
  const f = await setup(t);
  for (const error of ["429", "ratelimited", "offline", "internal_error"]) {
    f.calls.length = 0;
    f.state.errors["slackLists.items.create"] = ["", error];
    const result = await f.edit({ add: [row, row, row], remove: ["R4"] });
    const unknown = error === "offline" || error === "internal_error";
    assert.deepEqual(result.results.map(r => r.status), ["changed", unknown ? "unconfirmed" : "not changed", "not changed", "not changed"]);
    assert.equal(f.bodies("slackLists.items.create").length, 2);
    assert.equal(f.bodies("slackLists.items.delete").length, 0);
  }
  f.state.errors["slackLists.items.update"] = ["invalid_option_id", "offline"];
  const update = await f.edit({ update: ["R1", "R2", "R3"].map(row => ({ row, values: { Done: true } })) });
  assert.deepEqual(update.results.map(r => r.status), ["not changed", "unconfirmed", "not changed"]);
  assert.equal(f.bodies("slackLists.items.update").length, 2);
  f.state.errors["slackLists.items.delete"] = ["offline"];
  const remove = await f.edit({ remove: ["R4", "R5"] });
  assert.deepEqual(remove.results.map(r => r.status), ["unconfirmed", "not changed"]);
  assert.equal(f.bodies("slackLists.items.delete").length, 1);
});

test("the requester and the room must both have access before fetching any items", async t => {
  const f = await setup(t);
  f.state.errors["files.info"] = ["file_not_found", "permission_denied"];
  const missing = await f.read().then(() => assert.fail(), (e: Error) => e.message);
  await assert.rejects(f.read(), { message: missing });
  for (const file of [{ user: "USENDER", filetype: "quip" }, { user: "USENDER", id: "FOTHER" }, { org_or_workspace_access: "none" },
    { shares: { public: { CPUBLIC: [{ team_id: "TOTHER", access: "write" }] } } },
    { dm_mpdm_users_with_file_access: [{ user_id: "UOTHER", access: "write" }] }, { shares: { private: { DDM: [{}] } } }]) {
    f.state.file = file;
    await assert.rejects(f.read(), { message: missing });
  }
  f.state.file = { user: "USENDER" };
  for (const channel of ["GROOM", "CROOM"]) await assert.rejects(f.read(channel), { message: missing });
  for (const ref of [permalink.replace("lists", "docs"), permalink.replace(".slack", ".notslack")]) {
    await assert.rejects(f.read("DDM", ref), { message: missing });
  }
  assert.equal(f.bodies("slackLists.items.list").length, 0);
  f.state.errors["slackLists.items.list"] = ["list_not_found"];
  await assert.rejects(f.read(), { message: missing });
});

test("owner, individual, workspace, local public and verified private grants use the strongest access", async t => {
  const f = await setup(t);
  assert.equal((await f.read()).canEdit, true);
  for (const access of ["read", "write"]) {
    f.state.file = { org_or_workspace_access: access };
    assert.equal((await f.read("GROOM")).canEdit, access === "write");
    f.state.file = { shares: { public: { CPUBLIC: [{ team_id: f.team, access }] } } };
    assert.equal((await f.read("CROOM")).canEdit, access === "write");
    f.state.file = { org_or_workspace_access: "read", dm_mpdm_users_with_file_access: [{ user_id: "USENDER", access }] };
    assert.equal((await f.read()).canEdit, access === "write");
  }
  f.state.file = { shares: { private: { GROOM: [{ access: "write" }] } } };
  await assert.rejects(f.read(), /unavailable/);
  f.room.members.push("USENDER");
  assert.equal((await f.read("GROOM")).canEdit, true);
  assert.equal((await f.read()).canEdit, true);
  await assert.rejects(f.read("CROOM"), /unavailable/);
});

test("read-only, foreign, Slack Connect and unverifiable shares prevent even row deletion", async t => {
  const f = await setup(t);
  for (const file of [{ org_or_workspace_access: "read" }, { dm_mpdm_users_with_file_access: [{ user_id: "USENDER" }] },
    ...["CFOREIGN", "CCONNECT", "COTHERTEAM"].map(id =>
      ({ user: "USENDER", shares: { private: { [id]: [{ team_id: id === "CFOREIGN" ? "TOTHER" : f.team }] } } }))]) {
    f.state.file = file;
    assert.equal((await f.read()).canEdit, false);
    await assert.rejects(f.edit({ remove: ["R1"] }), /unavailable/);
  }
  assert.equal(f.bodies("slackLists.items.delete").length, 0);
});

test("list tools require a verified interactive internal Slack chat at offer and execution", async t => {
  const f = await setup(t);
  const available = await dynamicEvaluate(tools)(f.makeContext("CROOM"));
  assert.deepEqual(Object.keys(available), Object.keys(slackListTools));
  for (const tool of Object.values(slackListTools)) assert.equal(tool.availableInSubagents, false);
  for (const key of ["external", "senderGuest", "unavailable"] as const) {
    f.room[key] = true;
    assert.equal(await dynamicEvaluate(tools)(f.makeContext("CROOM")), null);
    await assert.rejects(f.create("CROOM"), /verified member/);
    f.room[key] = false;
  }
  for (const attrs of [{ scheduledOccurrenceId: "run" }, { eventRunId: "run" }]) {
    const ctx = f.makeContext("DDM");
    Object.assign(ctx.session.auth.current.attributes, attrs);
    assert.equal(await dynamicEvaluate(tools)(ctx), null);
    await assert.rejects(readList(ctx.session.auth, { list }, ctx.abortSignal), /verified member/);
  }
  const other = f.makeContext("DDM");
  Object.assign(other.session.auth.current, { authenticator: "waka-web" });
  assert.equal(await dynamicEvaluate(tools)(other), null);
});

test("the product collector receives one content-free outcome per list tool call", async t => {
  const f = await setup(t);
  const events = captureProductEvents(t);
  const ctx = f.makeContext("DDM");
  const run = (callId: string) => {
    const tool = slackListTools.edit_slack_list as unknown as { execute(input: object, ctx: object): Promise<unknown> };
    return tool.execute({ list, add: [row, row] }, { ...ctx, callId });
  };
  for (const [outcome, errors] of [
    ["success", []], ["partial", ["", "over_row_maximum"]], ["unconfirmed", ["offline"]], ["failed", ["permission_denied"]],
  ] as const) {
    f.state.errors["slackLists.items.create"] = [...errors];
    await run(outcome);
    const event = await events.next();
    assert.equal(event.event, "waka_slack_list_action_finished");
    assert.equal(event.distinct_id, f.userId);
    assert.equal(event.properties.org_id, f.orgId);
    assert.deepEqual([event.properties.action, event.properties.outcome], ["edit", outcome]);
    assert.doesNotMatch(JSON.stringify(event), /FPLAN|UDANA|Send samples|over_row_maximum|permission_denied|example\.com/);
  }
  delete process.env.POSTHOG_KEY;
  await run("disabled");
  await events.none();
});
