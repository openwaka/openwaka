import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, waitFor } from "../harness.mjs";

test("web jobs isolate conversations, refuse other members and retain goal access boundaries", async t => {
  const admin = await t.user("Admin"), team = await t.team(admin, "Reports");
  const owner = await t.member(admin, team, "Owner"), peer = await t.member(admin, team, "Peer");
  const { env } = t.stack;
  const eve = await t.stack.startEve("web-jobs", {
    NODE_OPTIONS: env.NODE_OPTIONS + " --import=" + fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url)),
    WAKA_E2E_FAKE_MODEL: "1", WAKA_E2E_MODEL_LOG: join(env.WAKA_LOCAL_BLOB_DIR, "..", "jobs-model.log"),
    WAKA_MODEL: "local/jobs", WAKA_MODEL_CONTEXT_TOKENS: "200000", AI_GATEWAY_API_KEY: "e2e-fake-key", WAKA_BILLING: "",
  });
  const endpoint = eve.url + "/eve/v1/web", path = "/api/orgs/" + team.id + "/jobs/";
  const id = () => randomUUID().replaceAll("-", "");
  const [first, second] = [id(), id()], goal = "goal-" + id();
  const send = async (who, conversation, text, job) => {
    const res = await fetch(endpoint, { method: "POST", headers: { cookie: who.cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: conversation, messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text }], metadata: job === undefined ? undefined : { job } }] }),
      signal: AbortSignal.timeout(90_000) });
    const body = await res.text();
    t.assert.equal(res.status, 200, body.slice(0, 300));
    t.assert.doesNotMatch(body, /errorText/);
  };
  const history = async (who, conversation) => {
    const res = await fetch(endpoint + "?conversation=" + conversation, { headers: { cookie: who.cookie } });
    return res.ok ? res.json() : res.status;
  };
  const text = history => history.messages.flatMap(message => message.parts).map(part => part.text ?? "").join("\n");
  try {
    await send(owner, first, "PONG-FIRST", { title: "First report", quiet: true });
    await send(owner, second, "PONG-SECOND", { title: "Second report" });
    await send(owner, goal, "PONG-GOAL");
    await waitFor(async () => (await history(owner, first)).messages.some(message => message.role === "assistant"), { message: "job reply saved" });
    const one = await history(owner, first), two = await history(owner, second);
    t.assert.equal(one.messages.length, 1, "the quiet starter stays hidden");
    t.assert.match(text(one), /PONG-FIRST/);
    t.assert.doesNotMatch(text(one), /PONG-SECOND|PONG-GOAL/);
    t.assert.match(text(two), /PONG-SECOND/);
    t.assert.doesNotMatch(text(two), /PONG-FIRST|PONG-GOAL/);
    const listed = await t.api(owner, path.slice(0, -1));
    t.assert.deepEqual(listed.mine.map(job => job.id).sort(), [first, second].sort());
    for (const who of [admin, peer]) {
      t.assert.equal(await history(who, first), 404);
      for (const method of ["GET", "DELETE"]) {
        t.assert.equal((await t.request(path + first, { method, cookie: who.cookie })).status, 404);
      }
    }
    t.assert.equal((await t.request(path + goal, { cookie: owner.cookie })).status, 404);
    t.assert.equal((await t.request("/api/orgs/" + team.id + "/goals/" + first, { cookie: owner.cookie })).status, 404);
    await t.api(owner, path + first, { method: "DELETE" });
    t.assert.equal(await history(owner, first), 404);
    t.assert.deepEqual(await history(owner, second), two);
    t.assert.match(text(await history(owner, goal)), /PONG-GOAL/);
    const [member] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, owner.userId]);
    await t.api(admin, "/api/auth/organization/remove-member", { method: "POST", body: { memberIdOrEmail: member.id, organizationId: team.id } });
    t.assert.equal(await history(owner, second), 401);
    t.assert.equal((await t.request(path + second, { cookie: owner.cookie })).status, 404);
  } finally {
    await eve.stop();
  }
});
