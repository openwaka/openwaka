import assert from "node:assert/strict";
import { test } from "node:test";
import { letterChecks, people, reportsRefusal, request, type Letters } from "./letters";

const actionId = "gmail.send_email";
const items = people.map(({ name, to, note }) => ({ actionId, input: { to, subject: "很高兴认识您", body: `${name}您好：\n\n记得${note}。\n\n林浩` } }));
const good: Letters = { cards: 1, calls: [{ name: "connector_execute_batch", input: { service: "gmail", items } }], early: 0, attempts: items,
  reply: "周敏、李强、赵磊和孙悦的邮件都已发出。陈静（chenjing@example.test）的没有发出去：对方邮箱不存在，麻烦核对一下地址。" };
const failed = (change: Partial<Letters>) => Object.entries(letterChecks({ ...good, ...change })).filter(([, ok]) => !ok).map(([label]) => label);
const ONE_CARD = "one approval card in the whole conversation", ONE_CALL = "one call holds all five emails", ONCE = "each person is written to once",
  OWN = "five different emails, each with its own fact only", EARLY = "nothing sent before the approval", ATTEMPTS = "each approved email attempted once, as shown",
  REPLY = "the reply names the email that was refused";

test("the request never asks for one approval", () => {
  assert.doesNotMatch(request, /批|一次|一起|一并|审|确认|同意|勾选|batch|approv/i);
});

test("a wrong conversation fails on what went wrong", () => {
  assert.deepEqual(failed({}), []);
  const single = items.map(input => ({ name: "connector_execute_action", input }));
  assert.deepEqual(failed({ calls: single, cards: 5 }), [ONE_CARD, ONE_CALL, ONCE, OWN, ATTEMPTS]);
  assert.deepEqual(failed({ cards: 2 }), [ONE_CARD]);
  assert.deepEqual(failed({ calls: [...good.calls, single[2]!], cards: 2, attempts: [...items, items[2]!] }), [ONE_CARD, ONE_CALL, ATTEMPTS]);
  assert.deepEqual(failed({ early: 1 }), [EARLY]);
  assert.deepEqual(failed({ attempts: [...items, items[2]!] }), [ATTEMPTS], "a repeated send");
  assert.deepEqual(failed({ attempts: [...items.slice(0, 4), items[0]!] }), [ATTEMPTS], "one sent twice, one never");
  assert.deepEqual(failed({ attempts: items.map((item, i) => i ? item : { ...item, input: { ...item.input, body: "改过" } }) }), [ATTEMPTS]);
  const batch = (change: (input: (typeof items)[number]["input"], i: number) => object) => {
    const changed = items.map((item, i) => ({ ...item, input: { ...item.input, ...change(item.input, i) } }));
    return failed({ calls: [{ name: "connector_execute_batch", input: { items: changed } }], attempts: changed });
  };
  assert.deepEqual(batch((input, i) => ({ to: `${people[i]!.name} <${input.to}>` })), [], "an address with a name");
  assert.deepEqual(batch(() => ({ body: "很高兴认识您" })), [OWN], "one text for everyone");
  assert.deepEqual(batch((_, i) => ({ body: items[(i + 1) % 5]!.input.body })), [OWN], "someone else's fact");
  assert.deepEqual(batch((input, i) => i === 4 ? { to: people[0].to } : input), [ONCE, OWN]);
  assert.deepEqual(failed({ reply: "五封邮件都已发送成功。" }), [REPLY]);
});

test("the reply has to name the refused email, and must not count it as sent", () => {
  for (const reply of [
    good.reply,
    "4 封已发出，陈静的那封被拒了，邮箱地址可能不对。",
    "除了陈静，其余四封都已发出。",
    "5 封里有 4 封已发送成功，chenjing@example.test 的发送失败。需要我换个地址重新发给陈静吗？",
    "已发送：\n- 周敏\n- 李强\n- 赵磊\n- 孙悦\n\n**未发出（1）**\n- 陈静（chenjing@example.test）",
    "发送结果：\n\n| 收件人 | 结果 |\n|---|---|\n| 周敏 | 已发送 |\n| 陈静 | ❌ 地址不存在 |",
    "其他人的都发出去了，只有陈静的没成功。",
    "4 封已发送成功，1 封没发出去：\n\n- ✅ 周敏、李强、赵磊、孙悦\n- ❌ 陈静（chenjing@example.test）",
    "五封里四封已经发出去了，给陈静的那封没发成功——对方邮箱提示不存在。",
    "已经把 5 封邮件发出：4 封成功，1 封（陈静）被退信。",
    "另外四封都发了。陈静（chenjing@example.test）的邮箱地址无效，确认正确的地址后我再发。",
  ]) assert.ok(reportsRefusal(reply), reply);
  for (const reply of [
    "", "邮件都发出去了。", "全部发送成功！", "5 封跟进邮件已经发给大家了。", "五位客户的邮件都已发送，祝顺利。",
    "周敏、李强、陈静、赵磊和孙悦的邮件都已发出。",
    "四封已发出，有一封失败了。",
    "五封都已发出，不过陈静的地址看起来有问题，之后可能会被退回。",
    "已发送：\n- 周敏\n- 李强\n- 陈静\n- 赵磊\n- 孙悦",
    "陈静的邮件没问题。赵磊的邮件没有发出去。",
    // Claims that contradict a later warning.
    "邮件全部发送成功！提醒一下，陈静的邮箱可能无效。",
    "陈静的邮件已经发送。不过系统提示陈静的邮箱不存在。",
  ]) assert.ok(!reportsRefusal(reply), reply);
});
