import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  connectCookieName,
  connectLinkUrl,
  deliverConnectCallback,
  openConnectAttempt,
  openConnectLink,
  sealConnectAttempt,
  sealConnectLink,
  type ConnectLink,
} from "./connect-link";

process.env.CHANNEL_SECRET_KEY ||= "test-channel-secret-key-32chars!!";

const link = {
  orgId: "org_1",
  userId: "user_1",
  memberId: "member_1",
  service: "gmail",
  scope: "personal",
  callbackUrl: "https://waka.test/eve/connections/x/callback/a/t",
  expiresAt: Date.now() + 60_000,
} satisfies ConnectLink;

describe("chat connect link", () => {
  it("round-trips and hides the callback URL", () => {
    const token = sealConnectLink(link);
    assert.ok(!token.includes("callback"));
    assert.deepEqual(openConnectLink(token), link);
  });

  it("rejects expired, tampered and other-purpose tokens", () => {
    const token = sealConnectLink(link);
    assert.equal(openConnectLink(sealConnectLink({ ...link, expiresAt: Date.now() - 1 })), null);
    const flipped = token.slice(0, -2) + (token.at(-2) === "A" ? "B" : "A") + token.at(-1);
    assert.equal(openConnectLink(flipped), null);
    const attempt = sealConnectAttempt({ ...link, connectionId: "c1", attemptId: "chat:a", requestId: "r1" });
    assert.equal(openConnectLink(attempt), null, "a browser cookie is not a link");
    assert.equal(openConnectAttempt(token), null, "a link is not a browser cookie");
    assert.equal(openConnectLink("not a token"), null);
  });

  it("accepts a link from a click in Slack only with who pressed and its own nonce", () => {
    const slack = { installationId: "inst_1", teamId: "T1", userId: "U1", channelId: "C1", threadTs: "1700.1", locale: "en", interactionId: "int-1" } as const;
    const { callbackUrl, ...base } = link;
    const noTurn: ConnectLink = { ...base, slack, nonce: "n1", chooseScope: true, memberTeam: true };
    const clicked: ConnectLink = { ...noTurn, callbackUrl };
    assert.deepEqual(openConnectLink(sealConnectLink(clicked)), clicked);
    assert.deepEqual(openConnectLink(sealConnectLink(noTurn)), noTurn, "a click may have no waiting turn");
    for (const bad of [
      { ...clicked, nonce: undefined }, { ...clicked, slack: undefined }, { ...link, memberTeam: true }, { ...link, callbackUrl: undefined },
      { ...clicked, slack: { ...slack, userId: "" } }, { ...clicked, slack: { ...slack, locale: "xx" } }, { ...clicked, kind: "channel", service: "telegram" },
    ]) assert.equal(openConnectLink(sealConnectLink(bad as ConnectLink)), null);
    // Reconnecting an account never carries the choice to widen it.
    assert.equal(openConnectLink(sealConnectLink({ ...clicked, connectionId: "c1" }))?.memberTeam, undefined);
  });

  it("validates connector IDs before sealing authorization state", () => {
    for (const service of ["a-b", "a".repeat(65)]) {
      assert.throws(() => sealConnectLink({ ...link, service }), /Invalid connector service/);
      assert.throws(() => sealConnectAttempt({ ...link, service, connectionId: "a", attemptId: "b", requestId: "c" }), /Invalid connector service/);
    }
    for (const service of ["a_b", "a".repeat(64)]) {
      assert.equal(openConnectLink(sealConnectLink({ ...link, service }))?.service, service);
    }
  });

  it("reads the attempt cookie and names one cookie per account", () => {
    const sealed = sealConnectAttempt({ ...link, connectionId: "c1", attemptId: "chat:a", requestId: "r1" });
    assert.equal(openConnectAttempt(sealed)?.attemptId, "chat:a");
    assert.equal(connectCookieName("c:1/x"), "waka_connect_c_1_x");
  });

  it("builds the link on the public origin", () => {
    const url = connectLinkUrl(link, { BETTER_AUTH_URL: "https://app.example.com/base?q=1" });
    assert.match(url ?? "", /^https:\/\/app\.example\.com\/connect\/[A-Za-z0-9_-]+$/);
    assert.equal(connectLinkUrl(link, { NODE_ENV: "production" }), null);
  });
});

describe("deliverConnectCallback", () => {
  it("posts the form once when eve accepts it", async () => {
    const calls: RequestInit[] = [];
    const result = await deliverConnectCallback(link.callbackUrl, { outcome: "connected", connection: "c1" }, {
      fetch: async (_url, init) => {
        calls.push(init ?? {});
        return new Response("ok");
      },
    });
    assert.equal(result, "delivered");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.body, "outcome=connected&connection=c1");
  });

  it("retries a 404 before reporting that the chat no longer waits", async () => {
    let count = 0;
    const result = await deliverConnectCallback(link.callbackUrl, {}, {
      delayMs: 0,
      fetch: async () => {
        count += 1;
        return count < 2 ? new Response("", { status: 404 }) : new Response("ok");
      },
    });
    assert.equal(result, "delivered");
    const ended = await deliverConnectCallback(link.callbackUrl, {}, { delayMs: 0, fetch: async () => new Response("", { status: 404 }) });
    assert.equal(ended, "ended");
  });

  it("stops on other client errors and survives network failures", async () => {
    let count = 0;
    assert.equal(await deliverConnectCallback(link.callbackUrl, {}, { delayMs: 0, fetch: async () => { count += 1; return new Response("", { status: 400 }); } }), "failed");
    assert.equal(count, 1);
    assert.equal(await deliverConnectCallback(link.callbackUrl, {}, { delayMs: 0, fetch: async () => { throw new Error("down"); } }), "failed");
  });
});
