import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { applicationTools, offeredTools, toggleChoice, TOOL_ICONS } from "./early-access-form";

/** Every company type with every role, written out. "Other" and "None of these" follow in each. */
const EXPECTED = {
  ecommerce: {
    founder: ["Shopify", "WooCommerce", "Amazon Seller", "TikTok Shop", "Klaviyo", "Meta Ads", "Google Ads", "Gorgias", "Stripe", "QuickBooks", "HubSpot"],
    marketing: ["Shopify", "WooCommerce", "Amazon Seller", "TikTok Shop", "Klaviyo", "Meta Ads", "Google Ads", "Gorgias", "Semrush"],
    sales: ["Shopify", "WooCommerce", "Amazon Seller", "TikTok Shop", "Klaviyo", "Meta Ads", "Google Ads", "Gorgias", "HubSpot", "Salesforce", "Attio"],
    operations: ["Shopify", "WooCommerce", "Amazon Seller", "TikTok Shop", "Klaviyo", "Meta Ads", "Google Ads", "Gorgias", "QuickBooks", "NetSuite", "Zendesk"],
    product: ["Shopify", "WooCommerce", "Amazon Seller", "TikTok Shop", "Klaviyo", "Meta Ads", "Google Ads", "Gorgias", "Linear", "Jira", "Sentry"],
    other: ["Shopify", "WooCommerce", "Amazon Seller", "TikTok Shop", "Klaviyo", "Meta Ads", "Google Ads", "Gorgias", "QuickBooks", "NetSuite"],
  },
  saas: {
    founder: ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads", "QuickBooks"],
    marketing: ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads", "Semrush", "Klaviyo", "Meta Ads"],
    sales: ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads", "Attio"],
    operations: ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads", "QuickBooks", "NetSuite", "Zendesk"],
    product: ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads", "Linear", "Jira", "Sentry"],
    other: ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads", "QuickBooks", "NetSuite"],
  },
  agency: {
    founder: ["Google Ads", "Meta Ads", "TikTok Ads", "Semrush", "HubSpot", "Asana", "ClickUp", "Stripe", "QuickBooks"],
    marketing: ["Google Ads", "Meta Ads", "TikTok Ads", "Semrush", "HubSpot", "Asana", "ClickUp", "Klaviyo"],
    sales: ["Google Ads", "Meta Ads", "TikTok Ads", "Semrush", "HubSpot", "Asana", "ClickUp", "Salesforce", "Attio"],
    operations: ["Google Ads", "Meta Ads", "TikTok Ads", "Semrush", "HubSpot", "Asana", "ClickUp", "QuickBooks", "NetSuite", "Zendesk"],
    product: ["Google Ads", "Meta Ads", "TikTok Ads", "Semrush", "HubSpot", "Asana", "ClickUp", "Linear", "Jira", "Sentry"],
    other: ["Google Ads", "Meta Ads", "TikTok Ads", "Semrush", "HubSpot", "Asana", "ClickUp", "QuickBooks", "NetSuite"],
  },
  "other-tech": {
    founder: ["HubSpot", "Salesforce", "Stripe", "Zendesk", "Jira", "Datadog", "QuickBooks"],
    marketing: ["HubSpot", "Salesforce", "Stripe", "Zendesk", "Jira", "Datadog", "Semrush", "Klaviyo", "Meta Ads"],
    sales: ["HubSpot", "Salesforce", "Stripe", "Zendesk", "Jira", "Datadog", "Attio"],
    operations: ["HubSpot", "Salesforce", "Stripe", "Zendesk", "Jira", "Datadog", "QuickBooks", "NetSuite"],
    product: ["HubSpot", "Salesforce", "Stripe", "Zendesk", "Jira", "Datadog", "Linear", "Sentry"],
    other: ["HubSpot", "Salesforce", "Stripe", "Zendesk", "Jira", "Datadog", "QuickBooks", "NetSuite"],
  },
  other: {
    founder: ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk", "QuickBooks"],
    marketing: ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk", "Semrush", "Klaviyo", "Meta Ads"],
    sales: ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk", "Attio"],
    operations: ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk", "QuickBooks", "NetSuite"],
    product: ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk", "Linear", "Jira", "Sentry"],
    other: ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk", "QuickBooks", "NetSuite"],
  },
} as const;
const kinds = ["ecommerce", "saas", "agency", "other-tech", "other"] as const;
const roles = ["founder", "marketing", "sales", "operations", "product", "other"] as const;

test("each company type and role offers its tools in order, then Other and None of these", () => {
  for (const kind of kinds) for (const role of roles) {
    assert.deepEqual(applicationTools(kind, role, []), [...EXPECTED[kind][role], "other", "None of these"], `${kind} ${role}`);
  }
});

test("tools chosen before the company type or role changed stay visible once", () => {
  assert.deepEqual(applicationTools("saas", "sales", ["Gorgias", "Stripe", "other", "Amazon Seller"]),
    ["HubSpot", "Salesforce", "Stripe", "Intercom", "PostHog", "Mixpanel", "Google Ads", "Attio", "Gorgias", "Amazon Seller", "other", "None of these"]);
  assert.deepEqual(applicationTools("other", "other", ["None of these"]),
    ["HubSpot", "Salesforce", "Shopify", "Stripe", "Google Ads", "Zendesk", "QuickBooks", "NetSuite", "other", "None of these"]);
});

test("None of these and the other choices clear each other", () => {
  assert.deepEqual(toggleChoice(["Shopify", "other"], "None of these"), ["None of these"]);
  assert.deepEqual(toggleChoice(["None of these"], "Shopify"), ["Shopify"]);
  assert.deepEqual(toggleChoice(["None of these"], "other"), ["other"]);
  assert.deepEqual(toggleChoice(["None of these"], "None of these"), []);
  assert.deepEqual(toggleChoice(["Shopify"], "Stripe"), ["Shopify", "Stripe"]);
  assert.deepEqual(toggleChoice(["Shopify", "Stripe"], "Shopify"), ["Stripe"]);
});

test("a saved draft keeps only what the form offers", () => {
  assert.deepEqual(offeredTools(["Gmail", "Google Calendar", "Outlook", "Google Drive", "Google Sheets", "Notion", "Google Analytics", "GitHub",
    "Search Console", "Mailchimp", "LinkedIn", "Calendly", "Airtable", "Figma", "unknown", "Shopify", "Sentry", "other"]), ["Shopify", "Sentry", "other"]);
  assert.deepEqual(offeredTools(["None of these"]), ["None of these"]);
});

test("every tool has an icon file, except the two that show their name only", () => {
  const tools = new Set<string>(Object.values(EXPECTED).flatMap(byRole => Object.values(byRole).flat()));
  assert.deepEqual([...tools].filter(tool => !TOOL_ICONS[tool]).sort(), ["Gorgias", "NetSuite"]);
  for (const [tool, file] of Object.entries(TOOL_ICONS)) {
    assert.ok(tools.has(tool), tool);
    assert.ok(existsSync(path.join(import.meta.dirname, "../public/brands/integrations", file)), file);
  }
});
