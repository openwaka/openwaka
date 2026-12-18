import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import { AccountSections } from "./connector-accounts";
import type { AccountRow } from "./connector-shared";

const shared: AccountRow = {
  id: "support", label: "Support", scope: "team", status: "active", canManage: true,
  allowExternalChannels: true, addedAt: "2026-06-15T12:00:00Z",
  addedBy: { id: "alex", name: "Alex", email: "alex@example.test", image: null },
};
const mine: AccountRow = { ...shared, id: "inbox", label: "Inbox", scope: "personal", status: "expired" };

function render(accounts: AccountRow[]) {
  return renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <AccountSections service="gmail" accounts={accounts} externalPermissionsEnabled connectable onReconnect={() => {}} />
    </LocaleProvider>,
  );
}

describe("service accounts", () => {
  it("puts Team first, counts every status and preserves the service order within each scope", () => {
    const html = render([mine, shared, { ...mine, id: "orders", label: "Orders", status: "reconnecting" }]);
    const [team, privatePanel] = html.split("</section>");
    assert.equal(html.match(/<ul/g)?.length, 2);
    assert.match(team, />Team<\/h2><span[^>]*>1</);
    assert.match(team, /href="\/connector\/gmail\/support"/);
    assert.match(team, />Added by Alex</);
    assert.match(team, />External</);
    assert.match(team, /aria-label="Active"/);
    assert.doesNotMatch(team, /Inbox|Orders/);
    assert.match(privatePanel, />Private<\/h2><span[^>]*>2</);
    assert.match(privatePanel, />Inbox<.*>Sign-in expired<.*>Reconnect<.*>Orders<.*>Reconnecting</);
    assert.equal(privatePanel.match(/>Reconnect</g)?.length, 1);
    assert.doesNotMatch(privatePanel, /Support|External/);
  });

  it("shows only Team for shared accounts", () => {
    const html = render([{ ...shared, status: "expired", canManage: false }]);
    assert.match(html, />Team<\/h2><span[^>]*>1</);
    assert.match(html, />Sign-in expired</);
    assert.doesNotMatch(html, />Private<|>Reconnect<|No accounts/);
  });

  it("shows only Private for the member's accounts", () => {
    const html = render([mine]);
    assert.match(html, />Private<\/h2><span[^>]*>1</);
    assert.match(html, />Inbox</);
    assert.doesNotMatch(html, />Team<|No accounts/);
  });

  it("retains the zero count and dashed empty state without a scope panel", () => {
    const html = render([]);
    assert.match(html, />0 connections</);
    assert.match(html, /border-dashed/);
    assert.match(html, />No accounts connected yet</);
    assert.doesNotMatch(html, /<ul|>Team<|>Private</);
  });
});
