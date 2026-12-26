import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { BillingReport } from "@/lib/api/billing";
import type { Locale } from "@/lib/locale";
import { billingFormat } from "./billing-format";
import { StoppedRequests } from "./billing-stopped-requests";

const view = (continuing: BillingReport["continuing"], locale: Locale = "en") =>
  renderToStaticMarkup(<StoppedRequests format={billingFormat(locale, "usd", "0.0025")} continuing={continuing} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("the reader opens their own stopped requests and only counts everyone else's", () => {
  const html = view({
    own: [
      { title: "Send the report", state: "waiting", channel: "web", url: "/chat" },
      { title: "", state: "running", channel: "slack", url: "https://example.slack.com/archives/C1/p1" },
      { title: "Plan the trip", state: "waiting", channel: "whatsapp", url: null },
    ],
    others: 2,
  });
  assert.equal(text(html), "Stopped requests Send the report Web · Continues when credits arrive Open conversation "
    + "Your request Slack · Continuing now Open conversation Plan the trip WhatsApp · Continues when credits arrive 2 more from other members");
  assert.deepEqual([...html.matchAll(/href="([^"]+)"( target="_blank")?/g)].map(([, href, outside]) => [href, Boolean(outside)]),
    [["/chat", false], ["https://example.slack.com/archives/C1/p1", true]]);
  assert.match(html, /aria-label="Open conversation: Send the report"/);
  assert.equal(text(view({ own: [], others: 1 }, "de")), "Unterbrochene Anfragen 1 weitere von anderen Mitgliedern");
});
