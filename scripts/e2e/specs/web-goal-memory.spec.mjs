import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { test, waitFor } from "../harness.mjs";
import { startGateway } from "../fake-gateway.mjs";

test("private goal memory requires its owner's card and commits once across tabs", async t => {
  const requests = [], fact = "每周五下午三点核对库存。", request = "请让团队记住，" + fact;
  const note = "先私下核对本周的库存差异。";
  const gateway = await startGateway({ [note]: ["", "好，核对结果先留在这里。"], [request]: ["", "已处理。"] }, said => said.includes(request)
    ? { name: "organization__save_memory", input: { request, text: fact } } : null, r => requests.push(r));
  const owner = await t.user("Owner"), team = await t.team(owner, "Inventory");
  const reader = await t.member(owner, team, "Reader");
  const [{ id: member }] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, owner.userId]);
  const id = randomUUID(), chat = randomUUID(), conversation = "goal-" + randomUUID();
  await t.query('UPDATE "user" SET locale=\'zh\' WHERE id=$1', [owner.userId]);
  await t.query(`INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,'web',$3,'p2p',$4)`,
    [chat, team.id, "web:" + member + ":" + conversation, member]);
  await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,visibility,
    kind,"localStart","contextMode","timeZone","updatedAt") VALUES ($1,$2,$3,$4,'核对库存','核对库存',1250000,$5,'active','personal',
    'once',date_trunc('minute',now()),'conversation','UTC',now())`, [id, team.id, owner.userId, chat, { plan: [], log: [] }]);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("memory-goal", { ...env, ...gateway.env, WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_FLAG_WEB_GOALS: "1",
      WAKA_BILLING: "", RESEND_API_KEY: "" }, { cleanEnv: true });
    const send = async (user, text) => {
      const response = await fetch(web.url + "/eve/v1/web", { method: "POST", headers: { cookie: user.cookie, "content-type": "application/json" },
        body: JSON.stringify({ ...(user === owner && { id: conversation }), messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text }] }] }) });
      const body = await response.text();
      t.assert.equal(response.status, 200, body);
      return body;
    };
    await send(owner, note);
    const before = requests.at(-1);
    const body = await send(owner, request);
    t.assert.match(body, /保存到团队记忆/);
    t.assert.deepEqual(requests.at(-1).tools, before.tools);
    t.assert.deepEqual(requests.at(-1).prompt.filter(m => m.role === "system"), before.prompt.filter(m => m.role === "system"));
    await send(reader, "Before confirmation");
    t.assert.doesNotMatch(JSON.stringify(requests.at(-1)), /每周五|库存差异/);
    const tabs = await Promise.all([1440, 390].map(async width => {
      const page = await t.page(owner, { locale: "zh-CN", viewport: { width, height: width === 390 ? 844 : 900 } });
      await page.goto(web.url + "/goals?chat=" + id);
      const card = page.locator('[data-slot="chat-approval-card"]');
      await card.getByText("保存到团队记忆？").waitFor();
      t.assert.ok((await card.innerText()).includes(fact));
      t.assert.ok((await card.innerText()).includes("全团队都能看到保存的内容，Setall 会在之后的对话中引用。"));
      const name = "goal-memory-" + width;
      await t.screenshot(page, name, { caption: "The owner reviews the text, team access and use in future conversations." });
      if (process.env.WAKA_PROOF_DIR) await page.screenshot({ path: join(process.env.WAKA_PROOF_DIR, name + ".png") });
      return { page, button: card.getByRole("button", { name: "批准", exact: true }) };
    }));
    const answers = await Promise.all(tabs.map(async ({ page, button }) => {
      const pending = page.waitForResponse(r => r.url().endsWith("/eve/v1/web") && r.request().method() === "POST");
      await button.click();
      return (await pending).status();
    }));
    t.assert.deepEqual(answers.sort(), [200, 409]);
    await waitFor(() => requests.some(r => r.prompt.some(m => m.role === "tool" && JSON.stringify(m).includes('"success":true'))),
      { message: "successful memory receipt" });
    await send(reader, "After confirmation");
    const memory = requests.at(-1).prompt.filter(m => JSON.stringify(m).includes("Persistent memories for organization"));
    t.assert.equal(JSON.stringify(memory).split(fact).length, 2);
    t.assert.doesNotMatch(JSON.stringify(requests.at(-1)), /库存差异|请让团队记住/);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 180_000 });
