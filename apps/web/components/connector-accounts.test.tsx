import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { appEventExamples } from "@/lib/app-event-examples";
import { HIDDEN_CHAT_APP_CONNECTORS } from "@/lib/connector-connect-mode";
import { DICTIONARY, LocaleProvider } from "@/lib/i18n";
import { LOCALES } from "@/lib/locale";
import { accountContentNotice } from "@/lib/mailbox-services";
import { ConnectorAccessForm, SharedWithYou } from "./connector-access";
import { AccountSections, DisconnectConfirmHint, disconnectAccountConfirmKey, WatchSuggestions } from "./connector-accounts";
import { authMarks, type AccountRow } from "./connector-shared";

const shared: AccountRow = {
  id: "support", label: "Support", scope: "team", accessScope: "team", status: "active", canManage: true,
  isOwner: false, department: null, sharedWith: [], sharedBy: null, canShareToTeam: false,
  allowExternalChannels: true, addedAt: "2026-06-15T12:00:00Z",
  addedBy: { id: "alex", name: "Alex", email: "alex@example.test", image: null },
};
const mine: AccountRow = { ...shared, id: "inbox", label: "Inbox", scope: "personal", accessScope: "personal", status: "expired", isOwner: true, canShareToTeam: true };
const maya = { memberId: "member-maya", userId: "maya", name: "Maya", email: "maya@example.test" };
const lee = { ...maya, memberId: "member-lee", userId: "lee", name: "Lee" };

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

  it("puts shared accounts between Team and Private and says who shares them", () => {
    const html = render([
      mine, shared,
      { ...mine, id: "sales", label: "Sales", accessScope: "shared", sharedWith: [maya, lee] },
      { ...mine, id: "help", label: "Help", accessScope: "shared", sharedWith: [maya] },
      { ...mine, id: "press", label: "Press", accessScope: "shared", isOwner: false, canManage: false, canShareToTeam: false, sharedBy: lee },
    ]);
    const [team, sharedPanel, privatePanel] = html.split("</section>");
    assert.match(team, />Team<\/h2>/);
    assert.match(sharedPanel, />Shared<\/h2><span[^>]*>3</);
    assert.match(sharedPanel, />Sales<.*>Shared with 2 teammates<.*>Help<.*>Shared with 1 teammate<.*>Press<.*>Shared by Lee</);
    assert.equal(sharedPanel.match(/>Reconnect</g)?.length, 2, "only the owner can reconnect");
    assert.doesNotMatch(sharedPanel, /Added by|Maya/);
    assert.match(privatePanel, />Private<\/h2><span[^>]*>1</);
  });

  it("retains the zero count and dashed empty state without a scope panel", () => {
    const html = render([]);
    assert.match(html, />0 connections</);
    assert.match(html, /border-dashed/);
    assert.match(html, />No accounts connected yet</);
    assert.doesNotMatch(html, /<ul|>Team<|>Private</);
  });

  it("shows permanent-expiry and unavailable-disconnect copy only for unavailable services, not setup_required", () => {
    const renderMode = (modes: ("setup_required" | "unavailable")[], locale: "en" | "zh" = "zh") => {
      const connectable = authMarks({ modes }).length > 0;
      return renderToStaticMarkup(
        <LocaleProvider initialLocale={locale}>
          <AccountSections service="slack" accounts={[mine]} externalPermissionsEnabled connectable={connectable} modes={modes} onReconnect={() => {}} />
        </LocaleProvider>,
      );
    };

    const setupRequiredHtml = renderMode(["setup_required"], "zh");
    assert.doesNotMatch(setupRequiredHtml, /此连接已失效，无法重新登录/);
    assert.doesNotMatch(setupRequiredHtml, /重新连接/);
    assert.equal(disconnectAccountConfirmKey(["setup_required"]), "connectorDisconnectAccountConfirm");
    assert.doesNotMatch(DICTIONARY.zh[disconnectAccountConfirmKey(["setup_required"])], /无法在外部工具页重新添加/);

    const unavailableHtml = renderMode(["unavailable"], "zh");
    assert.match(unavailableHtml, /此连接已失效，无法重新登录/);
    assert.doesNotMatch(unavailableHtml, /重新连接/);
    assert.equal(disconnectAccountConfirmKey(["unavailable"]), "connectorDisconnectAccountConfirmUnavailable");
    assert.match(DICTIONARY.zh[disconnectAccountConfirmKey(["unavailable"])], /无法在外部工具页重新添加/);
  });
});

describe("removing access in the other service", () => {
  it("links the help article from the confirmation of an old chat account only", () => {
    for (const [locale, prefix] of [["en", ""], ["zh", "/zh"], ["pt-BR", "/pt-br"], ["de", "/de"]] as const) {
      const hint = (modes: string[]) => renderToStaticMarkup(<LocaleProvider initialLocale={locale}><DisconnectConfirmHint modes={modes} /></LocaleProvider>);
      assert.match(hint(["unavailable"]), new RegExp(`href="${prefix}/docs/old-chat-connections"`));
      assert.ok(hint(["unavailable"]).includes(DICTIONARY[locale].connectorDisconnectExternalHelp));
      assert.doesNotMatch(hint(["oauth"]), /href=/);
    }
  });

  it("gives steps for each hidden service in every language", () => {
    const names: Record<string, string> = {
      slack: "Slack", slackbot: "Slack Bot", telegram: "Telegram", imessage: "iMessage", microsoft_teams: "Microsoft Teams",
      microsoft_teams_bot: "Microsoft Teams Bot", whatsapp: "WhatsApp", chat_api_for_whatsapp: "Chat API for WhatsApp",
    };
    for (const folder of ["manual", "locales/zh", "locales/pt-BR", "locales/de"]) {
      const article = readFileSync(new URL(`../../../knowledge/${folder}/old-chat-connections.md`, import.meta.url), "utf8");
      for (const service of HIDDEN_CHAT_APP_CONNECTORS) assert.ok(names[service] && article.includes(`\n| ${names[service]} |`), `${folder}: ${service}`);
    }
  });
});

describe("requests to watch a new account", () => {
  const show = (service: string, name: string, locale: (typeof LOCALES)[number]) => renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}><WatchSuggestions service={service} name={name} onDismiss={() => {}} /></LocaleProvider>,
  );

  it("links each example to web chat with that exact request, in every language", () => {
    // Catalog service IDs. A misspelled one would never match a connected account.
    for (const service of ["gmail", "outlook", "googlecalendar", "googledrive", "googlesheets", "notion", "airtable", "one_drive", "github"]) {
      const written = new Set<string>();
      for (const locale of LOCALES) {
        const examples = appEventExamples(service, locale);
        assert.ok(examples.length === 2 || examples.length === 3, `${service} ${locale}`);
        for (const example of examples) written.add(example);
        const html = show(service, "Gmail", locale);
        const prompts = [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => {
          const url = new URL(href, "https://waka.test");
          assert.equal(url.pathname, "/chat");
          return url.searchParams.get("prompt");
        });
        assert.deepEqual(prompts, examples);
        assert.ok(html.includes(`>${DICTIONARY[locale].connectorWatchTitle.replace("{name}", "Gmail")}</h2>`));
        assert.ok(html.includes(`aria-label="${DICTIONARY[locale].connectorDismiss}"`));
      }
      assert.equal(written.size, LOCALES.length * appEventExamples(service, "en").length, `${service} is translated`);
    }
  });

  it("shows nothing for a service without examples", () => {
    for (const service of ["stripe", "shopify", "linear", "constructor"]) assert.doesNotMatch(show(service, "Stripe", "en"), /<section|href=/);
  });
});

describe("account access", () => {
  const form = (account: AccountRow, department: AccountRow["department"] = null) => renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <ConnectorAccessForm organizationId="org" service="gmail" account={account} department={department} admin={false} onSaved={() => {}} />
    </LocaleProvider>,
  );
  const options = (html: string) => [...html.matchAll(/<input type="radio"[^>]*value="(\w+)"[^>]*>([^<]+)</g)].map(([tag, , label]) => `${label}${tag.includes(' checked=""') ? "*" : ""}${tag.includes(' disabled=""') ? "-" : ""}`);

  it("gives the owner three choices and saves nothing until one changes", () => {
    const html = form(mine);
    assert.deepEqual(options(html), ["Only me*", "Specific teammates", "Whole team"]);
    assert.match(html, /<button[^>]* disabled=""[^>]*>Save</);
    assert.doesNotMatch(html, />Cancel</);
    assert.deepEqual(options(form({ ...mine, accessScope: "shared", sharedWith: [maya] })), ["Only me", "Specific teammates*", "Whole team"]);
    assert.deepEqual(options(form({ ...mine, canShareToTeam: false })), ["Only me*", "Specific teammates", "Whole team-"]);
  });

  it("offers the owner's department once it is theirs, and says who decides who is in it", () => {
    assert.deepEqual(options(form(mine, "finance")), ["Only me*", "Specific teammates", "My department (Finance)", "Whole team"]);
    const saved = form({ ...mine, accessScope: "department", department: "finance" }, "finance");
    assert.deepEqual(options(saved), ["Only me", "Specific teammates", "My department (Finance)*", "Whole team"]);
    assert.match(saved, /in Finance can read data.*change nothing.*admin confirms who is in the department/);
    assert.doesNotMatch(saved, /get an email/, "the email went out when it was saved");
    // The owner moved on. The account stays with the department it was shared with, which is no longer theirs.
    for (const own of ["sales", null] as const) {
      assert.deepEqual(options(form({ ...mine, accessScope: "department", department: "finance" }, own)), ["Only me", "Specific teammates", "Finance*", "Whole team"]);
    }
  });

  it("shows a department's member whose account it is, without a way to remove it", () => {
    const account: AccountRow = { ...mine, accessScope: "department", department: "finance", isOwner: false, canManage: false, sharedBy: lee };
    const html = renderToStaticMarkup(
      <LocaleProvider initialLocale="en"><SharedWithYou organizationId="org" service="gmail" owner={lee} onLeft={() => {}} account={account} /></LocaleProvider>,
    );
    assert.match(html, />Shared with your department by Lee, read only</);
    assert.doesNotMatch(html, /<button/);
    assert.match(render([account]), /Shared by Lee/);
    assert.match(render([{ ...account, isOwner: true, sharedBy: null }]), /Shared with Finance/);
  });

  it("gives everyone who manages a team account the same three choices and keeps it read-only for other members", () => {
    const manager = form(shared);
    assert.deepEqual(options(manager), ["Only me", "Specific teammates", "Whole team*"]);
    assert.doesNotMatch(manager, /<fieldset disabled/);
    assert.match(manager, /<button[^>]* disabled=""[^>]*>Save</);
    const member = form({ ...shared, canManage: false });
    assert.deepEqual(options(member), ["Only me", "Specific teammates", "Whole team*"]);
    assert.match(member, /<fieldset disabled/);
    assert.doesNotMatch(member, />Save</);
  });

  it("says who manages a team account and that tool permissions carry over, in every language", () => {
    for (const locale of LOCALES) {
      const text = DICTIONARY[locale];
      for (const hint of [text.connectorAccessShareHint, text.connectorAccessTeamConfirm]) {
        for (const mode of [text.connectorToolAuto, text.connectorToolAsk, text.connectorToolOff]) assert.ok(hint.includes(mode), `${locale}: ${mode}`);
      }
    }
    assert.match(DICTIONARY.en.connectorAccessTeamConfirm, /^Everyone on the team can use this account\. You and team admins can manage it or change access anytime\./);
  });

  it("says before sharing that teammates can see everything, and names codes and password resets only for a mailbox", () => {
    const { connectorAccessSeesAll: all, connectorAccessSeesAllMail: mail } = DICTIONARY.en;
    const render = (service: string, account: AccountRow) => renderToStaticMarkup(
      <LocaleProvider initialLocale="en"><ConnectorAccessForm organizationId="org" service={service} account={account} department="finance" admin={false} onSaved={() => {}} /></LocaleProvider>,
    );
    const chosen: AccountRow = { ...mine, accessScope: "shared", sharedWith: [maya] };
    assert.ok(render("linear", chosen).includes(all));
    assert.ok(render("gmail", chosen).includes(mail));
    const withDepartment: AccountRow = { ...mine, accessScope: "department", department: "finance" };
    assert.ok(render("linear", withDepartment).includes(all));
    assert.ok(render("gmail", withDepartment).includes(mail));
    for (const service of ["linear", "gmail"]) for (const text of [all, mail]) assert.ok(!render(service, mine).includes(text), "a private account shows neither");
    for (const service of ["gmail", "outlook", "zoho_mail", "generic_imap", "agent_mail", "porteden"]) assert.equal(accountContentNotice(service), "connectorAccessSeesAllMail", service);
    for (const service of ["linear", "googledrive", "mailchimp", "outlook_calendar"]) assert.equal(accountContentNotice(service), "connectorAccessSeesAll", service);
  });

  it("tells a teammate whose account it is and offers only to remove it", () => {
    const html = renderToStaticMarkup(
      <LocaleProvider initialLocale="en">
        <SharedWithYou organizationId="org" service="gmail" owner={lee} onLeft={() => {}}
          account={{ ...mine, accessScope: "shared", isOwner: false, canManage: false, sharedBy: lee }} />
      </LocaleProvider>,
    );
    assert.match(html, />Shared with you by Lee</);
    assert.deepEqual([...html.matchAll(/<button[^>]*>([^<]*)</g)].map(([, label]) => label), ["Remove from my list"]);
  });

  it("keeps the teammate picker full width with exact integer row height (5 rows)", () => {
    const source = readFileSync(new URL("./connector-access.tsx", import.meta.url), "utf8");
    const picker = source.slice(source.indexOf("function TeammatePicker("), source.indexOf("export function SharedWithYou("));
    assert.ok(picker.includes('className="w-full space-y-3"'), "TeammatePicker root fills the parent account column");
    assert.doesNotMatch(picker, /\bmax-w-(?:xs|sm|md|lg|xl|2xl)\b/, "TeammatePicker must not pinch narrower than the account card below it");
    assert.ok(picker.includes("max-h-[286px]"), "5 × 56px rows + 4 × 1px dividers + 2px border = 286px exact");
    assert.ok(picker.includes("h-14"), "each teammate row has a uniform 56px height so scrolling never clips a half row");
  });
});
