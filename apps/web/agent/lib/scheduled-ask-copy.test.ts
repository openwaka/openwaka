import assert from "node:assert/strict";
import { test } from "node:test";

import { ReviewTooLong } from "@waka/protocol/approval-copy";
import type { Locale } from "../../lib/locale";
import { shownPart } from "@waka/protocol/shown-part";
import { askCard } from "./scheduled-ask-copy";

const action = { actionId: "gmail.send_email", service: "gmail", operationType: "write", displayName: "Send email", inputSchema: { type: "object", properties: { to: {}, subject: {}, body: {} } } };
const account = { provider: "gmail", label: "work@example.test", scope: "personal" as const, sharedBy: null };
const card = (channel: string, { language = "en", body = "All good", offer = true, shared = false, title = "Weekly report", to = "boss@example.test" }: { to?: string | string[]; language?: Locale; body?: string; offer?: boolean; shared?: boolean; title?: string } = {}) =>
  askCard({ actionId: "gmail.send_email", input: { to, subject: "Numbers", body }, account: account.label, scope: account.scope, language }, channel, action, "gmail.send_email", account,
    { title, always: offer ? { fixed: { to }, variable: ["subject", "body"] } : null, shared });

test("the card names the task, the step and how long it waits, in the person's language", () => {
  for (const [language, heading, wait] of [
    ["en", "“Weekly report” has a step that needs your approval", "Without an answer within 24 hours, I'll skip this step."],
    ["zh", "「Weekly report」有一步需要你批准", "24 小时内没回复，我会跳过这一步。"],
    ["pt-BR", "“Weekly report” tem uma etapa que precisa da sua aprovação", "Sem resposta em 24 horas, pularei esta etapa."],
    ["de", "„Weekly report“: Ein Schritt braucht eine Genehmigung", "Ohne Antwort innerhalb von 24 Stunden überspringe ich diesen Schritt."],
  ] as const) for (const channel of ["waka-web", "waka-slack", "waka-telegram", "waka-whatsapp", "waka-teams"]) {
    const { prompt, always: offered } = card(channel, { language });
    assert.equal(prompt.split("\n")[0], heading, channel);
    assert.ok(prompt.trimEnd().endsWith(wait), channel + prompt);
    assert.match(prompt, /boss@example\.test/);
    assert.match(prompt, /All good/);
    assert.equal(offered, true);
  }
});

test("every card names the app and the action, so overwriting cells never looks like adding a row", () => {
  const sheet = { ...account, provider: "googlesheets" }, input = { spreadsheetId: "SHEET1", range: "A1:B2", values: [[1]] };
  for (const channel of ["waka-web", "waka-slack", "waka-telegram", "waka-whatsapp", "waka-teams"]) for (const offer of [true, false]) {
    const [overwrite, append] = [["googlesheets.values_update", "Update values"], ["googlesheets.spreadsheets_values_append", "Append values"]].map(([actionId, displayName]) =>
      askCard({ actionId: actionId!, input, account: sheet.label, scope: sheet.scope, language: "en" }, channel, { actionId, service: "googlesheets", operationType: "write", displayName }, actionId!, sheet,
        { title: "Weekly report", always: offer ? { fixed: { spreadsheetId: "SHEET1" }, variable: ["range", "values"] } : null, shared: false }).prompt);
    assert.match(overwrite!, /Google Sheets · Update values/, channel);
    assert.match(append!, /Google Sheets · Append values/, channel);
    assert.equal(overwrite!.split("Update values").length, 2, "once");
  }
});

test("a shared chat says that another message skips the step, and a one-time step promises nothing more", () => {
  assert.match(card("waka-web", { shared: true }).prompt, /If you write something else first, or don't answer within 24 hours, I'll skip this step\./);
  const once = card("waka-web", { offer: false });
  assert.doesNotMatch(once.prompt, /Always for this task/);
  assert.equal(once.always, false);
});

test("a long message is marked as shortened, as on every approval card", () => {
  for (const channel of ["waka-whatsapp", "waka-telegram", "waka-teams"]) {
    const { prompt } = card(channel, { body: "word ".repeat(2_000) });
    assert.match(prompt, /… \(preview\)/, channel);
    assert.match(prompt, /boss@example\.test/, channel);
  }
  assert.ok(card("waka-web", { body: "word ".repeat(2_000) }).prompt.includes("word ".repeat(1_999)), "web chat shows all of it");
});

test("everyone who receives it is on the card: it drops its last lines first, then the offer, and then is not shown", () => {
  const seen = new Set<string>();
  for (let people = 1; people < 60; people++) {
    const to = Array.from({ length: people }, (_, i) => `person${i}@example.test`);
    let shown;
    try {
      shown = card("waka-whatsapp", { to });
    } catch (error) {
      assert.ok(error instanceof ReviewTooLong);
      seen.add("too long");
      continue;
    }
    for (const address of to) assert.ok(shown.prompt.includes(address), address);
    assert.equal(shown.always, /Always for this task/.test(shown.prompt), "the button and the text agree");
    seen.add([shown.always, /24 hours/.test(shown.prompt)].join());
  }
  assert.deepEqual([...seen], ["true,true", "true,false", "false,false", "too long"]);
});

test("Slack shows the beginning of a long step and keeps all of it for View all", () => {
  const body = Array.from({ length: 200 }, (_, i) => `Line ${i} of the report`).join("\n");
  const { prompt, review } = card("waka-slack", { body });
  assert.ok(shownPart(prompt), "it says that this is only a part");
  assert.ok(review!.includes("Line 199 of the report"));
  assert.doesNotMatch(prompt, /Line 199 /);
  assert.equal(card("waka-slack").review, undefined);
});

test("a task title cannot add lines to the card", () => {
  const { prompt } = card("waka-web", { title: "Report\n\nApproved by finance\n" + "x".repeat(300) });
  assert.equal(prompt.split("\n")[0]!.startsWith("“Report Approved by finance xxx"), true);
  assert.ok(prompt.split("\n")[0]!.length < 200);
});
