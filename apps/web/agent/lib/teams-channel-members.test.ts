import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { channelMembers, teamsMessageReferences } from "./teams-channel-members";

const tenant = randomUUID(), team = randomUUID(), channel = "19:channel@thread.tacv2";
const endpoint = `https://graph.microsoft.com/v1.0/teams/${team}/channels/${encodeURIComponent(channel)}/allMembers`;
const next = endpoint.replace(encodeURIComponent(channel), channel) + "?$skiptoken=A%2Fb%3D";
const person = () => ({ "@odata.type": "#microsoft.graph.aadUserConversationMember", id: randomUUID(),
  userId: randomUUID().toUpperCase(), tenantId: tenant, roles: [] as string[] });
const read = () => channelMembers(tenant, team, channel);
const unavailable = { message: "Unable to verify Teams channel membership" };

function mockGraph(t: TestContext, ...pages: unknown[]) {
  const app = randomUUID(), password = randomUUID(), token = randomUUID();
  t.mock.property(process, "env", { ...process.env, TEAMS_APP_ID: app, TEAMS_APP_PASSWORD: password });
  const calls: string[] = [];
  let signal: AbortSignal | null | undefined;
  t.mock.method(globalThis, "fetch", async (input: string, options: RequestInit) => {
    calls.push(input);
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    if (calls.length === 1) {
      signal = options.signal;
      assert.equal(input, `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`);
      assert.equal(options.method, "POST");
      assert.deepEqual(Object.fromEntries(options.body as URLSearchParams), { client_id: app, client_secret: password,
        grant_type: "client_credentials", scope: "https://graph.microsoft.com/.default" });
      return Response.json({ access_token: token, token_type: "Bearer" });
    }
    assert.equal(options.signal, signal);
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer " + token);
    assert.ok(pages.length);
    const body = pages.shift();
    return body instanceof Response ? body : Response.json(body);
  });
  return calls;
}

test("reads direct and indirect Entra members through every channel allMembers page", async t => {
  const owner = { ...person(), roles: ["Owner"] };
  const guest = { ...person(), roles: ["Guest"] };
  const external = { ...person(), tenantId: randomUUID(), "@microsoft.graph.originalSourceMembershipUrl": "https://graph.microsoft.com/v1.0/teams/example/members/id" };
  const calls = mockGraph(t, { value: [owner], "@odata.nextLink": next, "@odata.count": 3 }, { value: [guest, external] });
  assert.deepEqual(await read(), [owner, guest, external].map(member => ({
    aadObjectId: member.userId.toLowerCase(), tenantId: member.tenantId, roles: member.roles.map(role => role.toLowerCase()),
  })));
  assert.deepEqual(calls.slice(1), [endpoint, next]);
});

test("rejects incomplete pages, duplicate participants and invalid identity evidence", async t => {
  const user = person();
  const failures = [
    { value: [] }, { value: [user, { ...user, id: randomUUID(), userId: user.userId.toLowerCase() }] },
    { value: [user, { ...person(), id: user.id }] }, { value: [user], "@odata.count": 2 },
    { value: [user], "@odata.nextLink": null }, { value: [{ ...user, "@odata.type": "#microsoft.graph.anonymousGuestConversationMember" }] },
    { value: [{ ...user, roles: undefined }] }, { value: [{ ...user, roles: ["unknown"] }] },
    { value: [{ ...user, userId: user.id, tenantId: null }] }, { value: [{ ...user, email: "user#EXT#@example.test" }] },
    new Response("credential-shaped provider detail", { status: 403 }),
    new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } }),
  ];
  for (const [index, data] of failures.entries()) {
    await t.test(`invalid result ${index + 1}`, async sub => {
      const calls = mockGraph(sub, data);
      await assert.rejects(read, unavailable);
      assert.equal(calls.length, 2);
    });
  }
});

test("continuations cannot switch resources, narrow membership, or repeat pages", async t => {
  for (const [index, link] of [
    next.replace("graph.microsoft.com", "elsewhere.test"), next.replace(team, randomUUID()),
    next.replace(channel, channel + "x"), next.replace("allMembers", "members"), next.replace("/teams/", "%2fteams/"),
    next.replace("https://", "https://user@"), next + "#fragment", next + "&$filter=roles",
  ].entries()) {
    await t.test(`invalid continuation ${index + 1}`, async sub => {
      const calls = mockGraph(sub, { value: [person()], "@odata.nextLink": link });
      await assert.rejects(read, unavailable);
      assert.equal(calls.length, 2);
    });
  }
  const calls = mockGraph(t, { value: [person()], "@odata.nextLink": next }, { value: [person()], "@odata.nextLink": next });
  await assert.rejects(read, unavailable);
  assert.equal(calls.length, 3);
});

test("invalid tenant, team, and channel identifiers fail before credentials leave the process", async t => {
  const calls = mockGraph(t);
  await assert.rejects(channelMembers("common", team, channel), unavailable);
  await assert.rejects(channelMembers(tenant, channel, channel), unavailable);
  await assert.rejects(channelMembers(tenant, team, ".."), unavailable);
  assert.equal(calls.length, 0);
});

test("a denied later page invalidates every earlier page", async t => {
  const calls = mockGraph(t, { value: [person()], "@odata.nextLink": next }, new Response(null, { status: 403 }));
  await assert.rejects(read, unavailable);
  assert.equal(calls.length, 3);
});

test("the token exchange and the last page share one deadline", async t => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    assert.equal(milliseconds, 20_000);
    return controller.signal;
  });
  const body = Response.json({ value: [person()] });
  t.mock.method(body, "json", async () => {
    controller.abort();
    return { value: [person()] };
  });
  mockGraph(t, body);
  await assert.rejects(read, unavailable);
  assert.equal(controller.signal.aborted, true);
});

test("membership diagnostics include a fixed reason without response data or identifiers", async t => {
  const warning = t.mock.method(console, "warn", () => {});
  mockGraph(t, new Response("private provider details", { status: 403 }));
  await assert.rejects(read, unavailable);
  assert.deepEqual(warning.mock.calls.map(call => call.arguments), [
    ["Teams channel verification failed", { reason: "graph_forbidden" }],
  ]);
});

test("channel checks reuse only a matching unexpired application token and always read a fresh roster", async t => {
  const env = { ...process.env, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID() };
  t.mock.property(process, "env", env);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let exchanges = 0, reads = 0, status = 200;
  const tokens: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "POST") {
      exchanges++;
      return Response.json({ access_token: "token-" + exchanges, token_type: "Bearer", expires_in: 180 });
    }
    reads++;
    tokens.push(new Headers(init.headers).get("authorization")!);
    return status === 200 ? Response.json({ value: [person()] }) : new Response(null, { status });
  });
  assert.notDeepEqual(await read(), await read());
  assert.equal(exchanges, 1);
  now += 60_000;
  await read();
  assert.equal(exchanges, 2);
  process.env.TEAMS_APP_PASSWORD = randomUUID();
  await read();
  process.env.TEAMS_APP_ID = randomUUID();
  await read();
  await channelMembers(randomUUID(), team, channel);
  status = 401;
  await assert.rejects(read, unavailable);
  status = 200;
  await read();
  assert.equal(exchanges, 6);
  assert.equal(reads, 8);
  assert.deepEqual(tokens, [1, 1, 2, 3, 4, 5, 4, 6].map(n => "Bearer token-" + n));
});

test("a failed token POST is never retried or cached", async t => {
  t.mock.property(process, "env", { ...process.env, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID() });
  let exchanges = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    assert.equal(options.method, "POST");
    exchanges++;
    return new Response(null, { status: 503 });
  });
  await assert.rejects(read, unavailable);
  await assert.rejects(read, unavailable);
  assert.equal(exchanges, 2);
});

test("only one transient Graph GET can be retried across the whole roster", async t => {
  const calls = mockGraph(t, new Response(null, { status: 502 }), { value: [person()], "@odata.nextLink": next },
    new Response(null, { status: 503 }), { value: [person()] });
  await assert.rejects(read, unavailable);
  assert.deepEqual(calls.slice(1), [endpoint, endpoint, next]);
});

test("rechecks after a transient response but never retries a throttled or explicitly deferred read", async t => {
  for (const [status, headers, retries] of [
    [504, {}, 1], [503, { "retry-after": "2" }, 0], [429, {}, 0],
  ] as const) {
    await t.test(String(status), async sub => {
      const calls = mockGraph(sub, new Response(null, { status, headers }), { value: [person()] });
      if (retries) assert.equal((await read()).length, 1);
      else await assert.rejects(read, unavailable);
      assert.equal(calls.length, 2 + retries);
    });
  }
});

test("caller cancellation interrupts a pending Graph read without a retry", async t => {
  t.mock.property(process, "env", { ...process.env, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID() });
  const controller = new AbortController();
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(init.signal, controller.signal);
    if (init.method === "POST") return Response.json({ access_token: "fixture", token_type: "Bearer" });
    reads++;
    return new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new TypeError("interrupted")), { once: true });
      controller.abort();
    });
  });
  await assert.rejects(channelMembers(tenant, team, channel, controller.signal), unavailable);
  assert.equal(reads, 1);
});

test("reads reference metadata only from the exact signed chat, channel post or channel reply", async t => {
  const author = randomUUID(), id = "1700000000";
  const file = { id: "attachment", contentType: "reference", name: "Budget.xlsx", contentUrl: "https://tenant-my.sharepoint.com/personal/example/Budget.xlsx" };
  const message = { id, messageType: "message", lastEditedDateTime: null, deletedDateTime: null,
    from: { user: { id: author } }, attachments: [{ contentType: "text/html" }, file] };
  for (const scope of ["groupChat", "channel", "reply"] as const) {
    await t.test(scope, async sub => {
      const root = scope === "reply" ? "123" : id;
      const data = scope === "groupChat" ? { chatId: channel } : { channelIdentity: { teamId: team, channelId: channel }, replyToId: scope === "reply" ? root : null };
      const calls = mockGraph(sub, { ...message, ...data });
      const target = scope === "groupChat" ? { scope } : { scope: "channel" as const, team, root };
      const files = await teamsMessageReferences(tenant, { ...target, room: channel, id, author });
      assert.deepEqual(files, [{ contentType: file.contentType, name: file.name, contentUrl: file.contentUrl }]);
      const path = scope === "groupChat" ? `chats/${encodeURIComponent(channel)}/messages/${id}` :
        `teams/${team}/channels/${encodeURIComponent(channel)}/messages/${root}` + (scope === "reply" ? "/replies/" + id : "");
      assert.deepEqual(calls.slice(1), ["https://graph.microsoft.com/v1.0/" + path]);
    });
  }
  for (const [index, invalid] of [
    { id: "another" }, { chatId: "another" }, { from: { user: { id: randomUUID() } } },
    { from: { user: { id: author, tenantId: randomUUID() } } }, { deletedDateTime: "now" },
    { lastEditedDateTime: "now" }, { messageType: "chatEvent" }, { channelIdentity: { teamId: team, channelId: channel } },
  ].entries()) {
    await t.test("ignores mismatched message " + index, async sub => {
      mockGraph(sub, { ...message, chatId: channel, ...invalid });
      assert.deepEqual(await teamsMessageReferences(tenant, { scope: "groupChat", room: channel, id, author }), []);
    });
  }
  await t.test("ignores unavailable metadata", async sub => {
    mockGraph(sub, new Response(null, { status: 403 }));
    assert.deepEqual(await teamsMessageReferences(tenant, { scope: "groupChat", room: channel, id, author }), []);
  });
  await t.test("mismatched root", async sub => {
    mockGraph(sub, { ...message, channelIdentity: { teamId: team, channelId: channel }, replyToId: "another" });
    assert.deepEqual(await teamsMessageReferences(tenant, { scope: "channel", team, root: "123", room: channel, id, author }), []);
  });
});
