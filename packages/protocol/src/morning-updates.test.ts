import assert from "node:assert/strict";
import { test } from "node:test";

import { FIRST_UPDATE_MAX, firstUpdateMessage, readReport, updateRequest } from "./morning-updates";

const days = Array.from({ length: 8 }, (_, index) => ({ day: `2026-12-${16 + index}`, value: 7000 + index * 100 }));
const table = ["| Date | Sales |", "| --- | ---: |", ...days.map(({ day, value }) => `| ${day} | ${value.toLocaleString("en-US")} |`)];
const list = "* **74 orders at $128 each** 8 more orders than last Wednesday\n* **The grey throw is almost gone** 12 left, about 4 sold a day";
const report = ["Yesterday you sold", "", "# $9,480", "", "12% more than last Wednesday", "", ...table, "", list].join("\n");

test("a report comes apart into its number, its days and the rest", () => {
  assert.deepEqual(readReport(report), { lead: "Yesterday you sold", headline: "$9,480", note: "12% more than last Wednesday", days, rest: list });
  // Without blank lines, with a second line of text before the number, and with formatting that only the page may add.
  assert.deepEqual(readReport(`Yesterday\nyour *site* had\n# **2,140** visitors #\n[8% more](https://a.test) than on 2\\*2\n${list}`),
    { lead: "Yesterday your site had", headline: "2,140 visitors", note: "8% more than on 2*2", days: [], rest: list });
  assert.deepEqual(readReport("昨天你的网站有\n\n# 2,140 位访客"), { lead: "昨天你的网站有", headline: "2,140 位访客", note: "", days: [], rest: "" });
  assert.equal(readReport("Open pull requests\n\n# snake_case_repo\n\n__3__ wait")!.headline, "snake_case_repo");
});

test("only a table with one number for each of several days becomes days", () => {
  const withRows = (...rows: string[]) => readReport(["Yesterday you sold", "# $1", "", "| Date | Sales |", "| - | - |", ...rows].join("\n"))!;
  const good = table.slice(2);
  assert.equal(withRows(...good).days.length, 8);
  for (const rows of [good.slice(0, 4), [...good, "| Total | 60,000 |"], [...good, "| 2026-12-24 | |"], [...good, "| 2026-12-24 | n/a |"], [...good, "| 2026-12-24 | 1 | 2 |"], [...good, "| 2026-12-24 | -5 |"]]) {
    const { days, rest } = withRows(...rows);
    assert.deepEqual(days, []);
    assert.ok(rest.startsWith("| Date | Sales |") && rest.endsWith(rows.at(-1)!), "it stays a table: " + rows.at(-1));
  }
});

test("a question, a title or a missing number is not a report", () => {
  for (const text of [
    "", "Which store do you mean?", "# $9,480", "Yesterday you sold\n\n## $9,480", "Yesterday you sold\n\nabout $9,480\n\n# Details",
    "Here is the plan\n\n# Everything we should do before the launch", "- Yesterday\n\n# $9,480", "Yesterday you sold\n\n#",
  ]) assert.equal(readReport(text), null, text);
});

test("the first message repeats the report for a chat app and says when the next one comes", () => {
  const message = firstUpdateMessage(readReport(report)!, { name: "Da_n", when: "Every day at 8:30 AM", locale: "en" });
  assert.equal(message, ["Hi Da\\_n, here's your first update.", "**Yesterday you sold $9,480**", "12% more than last Wednesday", list, "Every day at 8:30 AM, only for you. To change that, reply here."].join("\n\n"));

  // Someone without a name, and a report that Slack would not take in one message.
  const long = firstUpdateMessage({ ...readReport(report)!, rest: Array.from({ length: 200 }, (_, index) => `- **Product ${index}** sold ${"well ".repeat(8)}`).join("\n") }, { name: "", when: "Täglich um 08:30", locale: "de" });
  assert.match(long, /^Hallo, hier ist Ihr erstes Update\.\n\n[^]*- \*\*Product 0\*\*[^]* well\n\nTäglich um 08:30, nur für Sie\. [^\n]+$/);
  assert.ok(long.length <= FIRST_UPDATE_MAX && long.length > FIRST_UPDATE_MAX - 100, String(long.length));
});

test("a request names the service and asks for the shape that is read", () => {
  assert.match(updateRequest("ads", "Google Ads", "report", "en"), /^Look up in Google Ads what we spent.*\n\nAnswer with the report and nothing else/);
  assert.match(updateRequest("ads", "Google Ads", "message", "zh"), /^在 Google Ads 里查.*\n\n写成一条简短的聊天消息/);
  // The example in every language is a report itself.
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    const [lead, headline, note] = updateRequest("visitors", "Google Analytics", "report", locale).split("\n").filter((line) => /^[123]\. /.test(line)).map((line) => line.split(/[:：] ?/).at(-1)!);
    assert.deepEqual(readReport([lead, headline, note].join("\n\n")), { lead, headline: headline!.slice(2), note, days: [], rest: "" }, locale);
  }
});
