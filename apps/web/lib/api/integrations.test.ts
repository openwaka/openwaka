import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { db } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { GET } from "../../app/api/orgs/[orgId]/integrations/route";
import { setSessionResolverForTests } from "../auth/session-user";
import { captureEvents } from "../event-log-fixture";

after(() => db.$client.end());

async function fixture(t: TestContext) {
  const user = await makeTestUser(), orgId = await makeTestOrg();
  await makeTestMember(orgId, user);
  setSessionResolverForTests(async () => user);
  const saved = process.env;
  process.env = { ...saved, AISA_API_KEY: "fixture-secret", AISA_API_URL: "http://127.0.0.1" };
  t.after(async () => {
    process.env = saved;
    setSessionResolverForTests();
    await dropTestOrgs([orgId]);
    await dropTestUsers([user]);
  });
  const events = captureEvents(t);
  const read = async (query = "", signal?: AbortSignal) =>
    (await GET(new Request("http://localhost/" + query, { signal }), { params: Promise.resolve({ orgId }) })).json();
  const profile = () => Response.json({ data: [{ id: "team", name: "waka-org-" + orgId }] });
  return { read, profile, events, failure: { event: "upstream.failed", provider: "aisa", org_id: orgId } };
}

test("local integrations never call AIsa and the default still includes every available source", async t => {
  const { read, profile, events, failure } = await fixture(t);
  const fake = t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.pathname.endsWith("/profiles")) return profile();
    if (url.pathname.endsWith("/accounts")) return Response.json({ error: { code: "accounts.unavailable", message: "private" } }, { status: 503 });
    return Response.json({ data: [{ id: "adc_1", profileId: "team", platform: "google" }] });
  });
  const local = await read("?part=local");
  assert.equal(fake.mock.callCount(), 0);
  assert.deepEqual(local.accounts.map((a: { source: string }) => a.source), ["aisa_data"]);
  const remote = await read("?part=services");
  assert.deepEqual(remote.unavailable, ["social"]);
  assert.deepEqual(remote.accounts.map((a: { source: string }) => a.source), ["ads"]);
  assert.deepEqual(events.map(e => e.attributes), [{ ...failure, reason: "server_error", source: "social", http_status: 503, code: "accounts.unavailable" }]);
  const full = await read();
  assert.deepEqual(full.accounts, [...remote.accounts, ...local.accounts]);
  assert.deepEqual(full.unavailable, remote.unavailable);
});

test("a shared profile failure emits one event and no upstream text", async t => {
  const { read, events, failure } = await fixture(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { code: "invalid code", message: "private" } }, { status: 429 }));
  assert.deepEqual((await read()).unavailable, ["social", "ads"]);
  assert.deepEqual(events.map(e => e.attributes), [{ ...failure, reason: "rate_limit", source: "profile", http_status: 429 }]);
});

test("the account deadline logs only the slow source but leaving the page logs nothing", async t => {
  const { read, profile, events, failure } = await fixture(t);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  let deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 10_000 ? deadline.signal : timeout(ms));
  let started = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("/profiles")) return profile();
    if (url.pathname.endsWith("/accounts")) return Response.json({ data: [] });
    const signal = init.signal!;
    started.resolve();
    return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const slow = read();
  await started.promise;
  deadline.abort(new DOMException("deadline", "TimeoutError"));
  assert.deepEqual((await slow).unavailable, ["ads"]);
  assert.deepEqual(events.splice(0).map(e => e.attributes), [{ ...failure, reason: "timeout", source: "ads" }]);
  deadline = new AbortController();
  started = Promise.withResolvers<void>();
  const caller = new AbortController();
  const cancelled = read("?part=services", caller.signal);
  await started.promise;
  caller.abort();
  await cancelled;
  assert.deepEqual(events, []);
});

test("leaving one page never cancels the profile lookup of another", async t => {
  const { read, profile, events } = await fixture(t);
  const lookups: PromiseWithResolvers<Response>[] = [];
  const both = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    if (!url.pathname.endsWith("/profiles")) return Response.json({ data: [] });
    const lookup = Promise.withResolvers<Response>();
    init.signal!.addEventListener("abort", () => lookup.reject(init.signal!.reason), { once: true });
    if (lookups.push(lookup) === 2) both.resolve();
    return lookup.promise;
  });
  const caller = new AbortController();
  const left = read("?part=services", caller.signal);
  const open = read("?part=services");
  await Promise.race([both.promise, new Promise((_, reject) => setTimeout(reject, 5_000, new Error("the pages shared one lookup")).unref())]);
  caller.abort();
  await left;
  lookups.forEach(lookup => lookup.resolve(profile()));
  assert.deepEqual((await open).unavailable, []);
  // Social and ads still share one lookup within a page.
  assert.equal(lookups.length, 2);
  assert.deepEqual(events, []);
});
