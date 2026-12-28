import assert from "node:assert/strict";
import { test } from "node:test";

import { newsOf } from "./news";
import { AUTOMATION_HEADING, docAccessMarker, promptAnswers } from "./web-chat";

const says = (message: string) => newsOf(message, "Stock check");
const card = (...lines: string[]) => `${lines.join("\\\n")}\n\n1. Approve\n2. Deny\n\n${promptAnswers("ask", ["approve", "deny"])}`;

test("a report gives its number, whatever started it", () => {
  const report = "Yesterday you sold\n\n# $9,480\n\n12% more than last Wednesday\n\n- **74 orders** at $128 each";
  for (const message of [report, `${AUTOMATION_HEADING.en("Store sales")}\n\n${report}`]) {
    assert.deepEqual(says(message), { title: "Yesterday you sold $9,480", body: "12% more than last Wednesday" });
  }
});

test("a question stands under what it is about", () => {
  const options = `\n\n1. Ask Mia\n2. Not now\n\n${promptAnswers("ask", ["yes", "no"])}`;
  const news = { title: "The grey throw runs out in 3 days", body: "Ask Mia to reorder it?" };
  assert.deepEqual(says(`The grey throw runs out in 3 days. Ask Mia to reorder it?${options}`), news);
  assert.deepEqual(says(`**The grey throw** runs out in 3 days.\n\nShe last ordered it in May.\n\nAsk Mia to reorder it?${options}`), news);
  assert.deepEqual(says(`灰色毯子 3 天后断货。要让 Mia 补货吗？${options}`), { title: "灰色毯子 3 天后断货", body: "要让 Mia 补货吗？" });
  assert.deepEqual(says(`Which store do you mean?${options}`), { title: "Which store do you mean?", body: "" });
  // A point that needs more than a line gives the title to a short question.
  const long = "About four of the grey throws are sold every day, and only twelve are left.";
  assert.deepEqual(says(`${long} Ask Mia to reorder them?${options}`), { title: "Ask Mia to reorder them?", body: long });
});

test("an approval shows what would happen", () => {
  const mail = ["Send an email?", "To: <mia@example.test>", "Subject: Reorder 40 \\* 2 throws"];
  const body = "To: mia@example.test\nSubject: Reorder 40 * 2 throws";
  assert.deepEqual(says(card(...mail)), { title: "Send an email?", body });
  assert.deepEqual(says(`The grey throw runs out in 3 days.\n\n${card(...mail)}`), { title: "The grey throw runs out in 3 days", body: `Send an email?\n${body}` });
  assert.deepEqual(says("<!--waka-batch:session.ask-->\nSend 2 emails?\n- mia@example.test\n- owen@example.test\n\n1. Approve\n2. Deny"), { title: "Send 2 emails?", body: "" });
  assert.deepEqual(says(`${docAccessMarker({ docId: "plan", memberId: "mia" })}\n\nMia wants to see your document “Plan”`), { title: "Mia wants to see your document “Plan”", body: "" });
});

test("a long beginning goes under the job's name", () => {
  const long = "I compared the two shops, z. B. their prices and what they ask for shipping to Germany.";
  assert.deepEqual(says(`${long} Both are cheaper.\n\n- **Throw House**: $39\n- [Wool & Co](https://a.test): $42`),
    { title: "Stock check", body: `${long}\nBoth are cheaper.\nThrow House: $39\nWool & Co: $42` });
  const { body } = says(`${"word ".repeat(60)}end`)!;
  assert.match(body, /^(?:word )+w?o?r?d?…$/);
  assert.equal(body.length <= 180, true);
});

test("tables, code and marks for the page are not read out", () => {
  assert.deepEqual(says("## Done\n\n| Day | Sales |\n| - | - |\n| Mon | 3 |\n\n---\n\n```sh\n# not this\n```\n\n[sales.xlsx](/api/files/sales.xlsx)\n\n<!--waka-note-->"),
    { title: "Done", body: "sales.xlsx" });
  assert.equal(says("| Day | Sales |\n| - | - |\n| Mon | 3 |"), null);
  const failed = "“Stock” hit an error and couldn’t finish. Try again.";
  assert.deepEqual(says(`${failed}\n\n[View this run](/reminders/stock/runs/first)`), { title: "“Stock” hit an error and couldn’t finish", body: "Try again." });
  assert.deepEqual(says(`${failed}\n\nYou can continue it from the run page. [View this run](/reminders/stock/runs/first)`),
    { title: "“Stock” hit an error and couldn’t finish", body: "Try again.\nYou can continue it from the run page." });
});
