import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { APPROVAL_COPY } from "@waka/protocol/approval-copy";
import { withDetails } from "@waka/protocol/approval-details";
import { whatsappBatchText } from "@waka/protocol/batch-selection";
import { alwaysOffer } from "@waka/protocol/connector-always-approve";

import type { EmailApproval } from "@/lib/api/real-client";
import { LocaleProvider, type Locale } from "@/lib/i18n";
import { EmailApprovalCard } from "./email-approval-view";

function render(over: Partial<EmailApproval>, { locale = "en", answered = false }: { locale?: Locale; answered?: boolean } = {}) {
  const approval: EmailApproval = {
    status: "pending", outcome: null, prompt: "Send an email?\nTo: ana@example.com", batchSize: null, locale: "en",
    options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }], ...over,
  };
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}><EmailApprovalCard approval={approval} answered={answered} busy={false} onAnswer={() => {}} /></LocaleProvider>,
  );
  return { text: html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"), buttons: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => match[1]!.replace(/<[^>]+>/g, "")) };
}

test("a batch says that approving here approves every item, and how to pick some", () => {
  const prompt = whatsappBatchText("Send 3 emails?", ["Ana", "Ben", "Cleo"], "en");
  for (const [locale, all] of [["en", "Approve all (3)"], ["zh", "全部批准（3 项）"], ["pt-BR", "Aprovar tudo (3)"], ["de", "Alle freigeben (3)"]] as const) {
    const { text, buttons } = render({ prompt, batchSize: 3 }, { locale });
    assert.deepEqual(buttons, [all, APPROVAL_COPY[locale].deny]);
    assert.match(text, /1\. Ana\|2\. Ben\|3\. Cleo/);
    assert.match(text, /1,3/);
    assert.doesNotMatch(text, /ALL \/ NONE/);
  }
});

test("the card leads with what Setall will do, followed by what the email sent ahead of it", () => {
  const { text, buttons } = render({ prompt: withDetails(["To (1/1)\nana@example.com"], "Send an email?\nSubject: Offer\n" + alwaysOffer.en) });
  assert.match(text, /Send an email\?\|.*Subject:\| Offer\|To \(1\/1\)\|ana@example\.com/);
  assert.doesNotMatch(text, /Always approve/);
  assert.deepEqual(buttons, ["Approve", "Deny"]);
});

test("a settled request shows how it ended and nothing to press", () => {
  for (const [outcome, label] of [["approved", "Approved"], ["denied", "Denied"], ["expired", "Expired"], ["withdrawn", "Withdrawn"]] as const) {
    const { text, buttons } = render({ status: "settled", outcome });
    assert.deepEqual(buttons, []);
    assert.ok(text.endsWith(`|${label}|`), text);
  }
  assert.match(render({ status: "settled", outcome: "denied" }, { answered: true }).text, /nothing was run/);
  assert.match(render({ status: "settled", outcome: "approved" }, { answered: true }).text, /will reply on your email thread/);
});

test("stopping at a usage limit does not claim that nothing was run", () => {
  const prompt = APPROVAL_COPY.zh.usageLimitPrompt;
  assert.deepEqual(render({ prompt, locale: "zh" }).buttons, ["Approve", "Stop"]);
  const { text } = render({ prompt, locale: "zh", status: "settled", outcome: "denied" }, { answered: true });
  assert.ok(text.endsWith("|Stopped|"), text);
});
