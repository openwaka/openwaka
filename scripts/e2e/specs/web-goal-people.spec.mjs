import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, waitFor } from "../harness.mjs";

// Real HTTP, Better Auth, channel, Eve admission and goal tool. Only the model and external services are fixtures.
test("web goal: a colleague's message waits for the owner's approval and removal ends access", async t => {
  const owner = await t.user("Sam");
  const team = await t.team(owner, "Orders");
  const peer = await t.member(owner, team, "Robin");
  const [member] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, peer.userId]);
  const { env } = t.stack;
  const eve = await t.stack.startEve("goal-people", {
    NODE_OPTIONS: env.NODE_OPTIONS + " --import=" + fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url)),
    WAKA_E2E_FAKE_MODEL: "1", WAKA_E2E_MODEL_LOG: join(env.WAKA_LOCAL_BLOB_DIR, "..", "goal-model.log"),
    WAKA_MODEL: "local/goals", WAKA_MODEL_CONTEXT_TOKENS: "200000", AI_GATEWAY_API_KEY: "local-only",
    WAKA_FLAG_WEB_GOALS: "1", WAKA_BILLING: "",
  });
  const id = "goal-" + randomUUID();
  const url = eve.url + "/eve/v1/web";
  // The owner's browser has a short ID. A colleague gets the full address from the goal.
  let shared;
  const place = user => user === owner ? id : shared;
  const send = async (user, text, metadata, status = 200) => {
    const res = await fetch(url, { method: "POST", headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: place(user), messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text }], metadata }] }),
      signal: AbortSignal.timeout(90_000) });
    const body = await res.text();
    t.assert.equal(res.status, status, body.slice(0, 300));
    t.assert.doesNotMatch(body, /errorText/);
    return body;
  };
  const history = async (user, status = 200) => {
    const res = await fetch(url + "?conversation=" + encodeURIComponent(place(user)), { headers: { cookie: user.cookie } });
    t.assert.equal(res.status, status);
    return res.json();
  };
  const card = async () => {
    const last = (await history(owner)).messages.at(-1);
    const marker = /<!--waka-answers:(.*?)-->/.exec(last?.parts[0].text);
    t.assert.ok(marker, JSON.stringify(last));
    const [interactionId, optionId] = JSON.parse(decodeURIComponent(marker[1]));
    t.assert.equal(optionId, "approve");
    return (user, status) => send(user, "[waka:answer:" + encodeURIComponent(interactionId) + "] Approve", { answer: { interactionId, optionId } }, status);
  };
  try {
    await send(owner, "#e2e goal-start");
    await (await card())(owner);
    const { goalId } = await history(owner);
    t.assert.ok(goalId);
    const path = "/api/orgs/" + team.id + "/goals/" + goalId;
    const people = memberIds => t.api(owner, path, { method: "PATCH", body: { action: "people", memberIds } });
    const read = async () => (await t.query('SELECT "capMicros", board FROM reminder WHERE id=$1', [goalId]))[0];
    await people([member.id]);
    shared = (await t.api(peer, path)).goal.conversation;
    await send(owner, "#e2e goal-cap");
    const approve = await card();
    const before = await read();
    t.assert.ok(before.board.approval);
    const writing = send(peer, "yes, approve it");
    await waitFor(async () => (await history(owner)).messages.at(-1)?.parts[0].text === "yes, approve it", { message: "queued message in history" });
    await approve(peer, 403);
    t.assert.deepEqual(await read(), before);
    await approve(owner);
    t.assert.ok((await writing).includes("Read Robin"));
    t.assert.notEqual((await read()).capMicros, before.capMicros);
    t.assert.ok(!(await read()).board.approval);
    await waitFor(async () => (await history(peer)).messages.at(-1)?.parts[0].text.includes("Read Robin"), { message: "reply on reload" });

    // The owner is away while a check asks. The colleague answers in words, and the check goes on.
    await t.query(`UPDATE reminder SET board=board||$2,"nextRunAt"=date_trunc('minute',now())-interval '1 minute',"localStart"=date_trunc('minute',now())-interval '1 minute' WHERE id=$1`,
      [goalId, JSON.stringify({ progress: "#e2e goal-day PONG-DAY" })]);
    t.assert.equal((await fetch(eve.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);
    const question = await waitFor(async () => (await history(peer)).messages.findLast(message => message.parts[0].text.includes("Which day suits the customer?")), { message: "the check's question" });
    t.assert.match(question.id, /^reply::/);
    t.assert.ok((await read()).board.waitingFor);
    const [open] = JSON.parse(decodeURIComponent(/<!--waka-answers:(.*?)-->/.exec(question.parts[0].text)[1]));
    await send(peer, "Friday", { open });
    const after = await waitFor(async () => {
      const { messages } = await history(owner);
      const at = messages.findIndex(message => message.role === "user" && message.parts[0].text === "Friday");
      return messages[at + 1] && messages.slice(at);
    }, { message: "the check to go on" });
    t.assert.equal(after[0].metadata.author.name, "Robin");
    t.assert.match(after[1].parts[0].text, /PONG-DAY/);
    t.assert.ok(!(await read()).board.waitingFor);

    t.assert.match(await send(peer, "#e2e goal-question"), /Only Sam can approve this here/);
    const afterQuestion = (await history(owner)).messages.at(-1).parts[0].text;
    t.assert.equal(afterQuestion, "Only Sam can approve this here.");
    t.assert.ok(!(await read()).board.waitingFor);
    await people([]);
    await history(peer, 404);
    await send(peer, "Let me in", undefined, 404);
    t.assert.equal((await t.request(path, { cookie: peer.cookie })).status, 404);
    await people([member.id]);
    t.assert.ok((await history(peer)).messages.length);
  } finally {
    await eve.stop();
  }
});
