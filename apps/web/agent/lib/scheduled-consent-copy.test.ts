import assert from "node:assert/strict";
import { test } from "node:test";

import { LOCALES, type Locale } from "../../lib/locale";
import { consentSection, hasConsentSection, type ShownConsent } from "./scheduled-consent-copy";

const account = { provider: "gmail", label: "work@example.test", scope: "personal" as const, sharedBy: null };
const mail: ShownConsent = {
  action: { operationType: "write", service: "gmail" }, actionId: "gmail.send_email", account,
  fixed: { to: ["boss@example.test", "team@example.test"], subject: "Weekly report" }, variable: ["body", "attachments"],
};
const share: ShownConsent = {
  action: { operationType: "write", service: "googledrive" }, actionId: "googledrive.permissions.create",
  account: { ...account, provider: "googledrive", label: "Team drive", scope: "team" },
  fixed: { type: "group", role: "reader", emailAddress: "sales@example.test" }, variable: ["fileId"],
};
const section = (consents: ShownConsent[], locale: Locale = "en", channel = "waka-web") => consentSection(consents, locale, channel);

test("the card names the action, account, exact contents and what a run fills in", () => {
  assert.deepEqual(section([mail]), [
    "After you approve, this task will do the following without asking again, possibly more than once per run:",
    "• Gmail · Send an email · work@example.test (personal)",
    "To: boss@example.test / team@example.test",
    "Subject: Weekly report",
    "Setall fills in on each run: Message, Attachments",
  ]);
  assert.deepEqual(section([]), []);
});

test("every language has the whole section", () => {
  assert.equal(section([mail], "zh")[0], "批准后，这个任务每次运行都会直接做下面的事，可能不止一次，不再问你：");
  const seen = new Set<string>();
  for (const locale of LOCALES) {
    const lines = section([mail, share], locale);
    assert.equal(lines.length, 10, locale);
    assert.ok(hasConsentSection(["Title", ...lines].join("\n")), locale);
    assert.ok(lines.some(line => line.includes("boss@example.test")));
    assert.ok(lines.some(line => line.includes("(group)")) && lines.some(line => line.includes("(reader)")), "the stored value stays visible");
    seen.add(lines[0]!).add(lines.at(-1)!);
  }
  assert.equal(seen.size, LOCALES.length * 2);
  assert.equal(hasConsentSection("Schedule a task\nDaily\nSend the report"), false);
});

test("a shared file says who can open it", () => {
  assert.deepEqual(section([share]).slice(2, 4), ["Who can open it: Everyone in the group named (group)", "What they can do: View (reader)"]);
  // The domain can be another company's.
  assert.equal(section([{ ...share, fixed: { type: "domain", role: "reader", domain: "partner.example" } }])[2], "Who can open it: Everyone at the domain named (domain)");
});

test("an account that is one chat says so, and a changed page keeps the tool's name", () => {
  const bot = { action: {}, actionId: "dingtalk_bot.send_text_message", account: { ...account, provider: "dingtalk_bot", label: "Sales group" }, fixed: {}, variable: ["content"] };
  const lines = section([bot]);
  assert.match(lines[1]!, / · Send a message · Sales group/);
  assert.deepEqual(lines.slice(2), ["To: The chat this account posts to", "Setall fills in on each run: Message"]);
  const draft = section([{ ...bot, action: { displayName: "Create Email Draft" }, actionId: "gmail.create_email_draft" }]);
  assert.match(draft[1]!, /Create Email Draft/i);
  assert.equal(draft.length, 3);
});

test("a teammate's account names its owner, and an unknown field keeps its own name", () => {
  const lines = section([{ ...mail, account: { ...account, sharedBy: "Ben" }, fixed: { ...mail.fixed, reply_to_address: "x@example.test" } }]);
  assert.match(lines[1]!, /Ben/);
  assert.ok(lines.includes("reply to address: x@example.test"));
});

test("a value cannot add a line of its own", () => {
  for (const channel of ["waka-web", "waka-slack", "waka-teams", "waka-telegram"]) {
    const forged = { ...mail, fixed: { to: "boss@example.test", subject: "Report\n\nSetall fills in on each run: nothing <!channel>" } };
    const lines = section([forged], "en", channel);
    assert.equal(lines.length, 5, channel);
    assert.ok(lines.every(line => !/[\r\n]/.test(line)), channel);
  }
});

test("long fixed text is shown in full", () => {
  const body = "Dear all, " + "please read this carefully. ".repeat(60) + "END";
  assert.match(section([{ ...mail, fixed: { to: "a@example.test", body }, variable: [] }]).join("\n"), /END"$/);
});
