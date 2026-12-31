import assert from "node:assert/strict";
import { test } from "node:test";

import { McpClientError, McpSession, probeMcpServer } from "./mcp";
import { startFakeMcpServer, type FakeMcpServer } from "@waka/connector-client/testing";
import {
  McpOAuthError,
  beginMcpAuthorization,
  finishMcpAuthorization,
  freshMcpAccessToken,
  readMcpOAuthState,
  type McpOAuthState,
} from "./mcp-oauth";

const open = { allowPrivateNetwork: true } as const;
const redirectUrl = "http://localhost:3000/api/mcp-oauth/callback";

/** Follow the fake's /authorize, which approves at once, and return the code it redirects back with. */
async function approve(authorizationUrl: string): Promise<string> {
  const response = await fetch(authorizationUrl, { redirect: "manual" });
  const location = response.headers.get("location");
  assert.ok(location, `no redirect from ${authorizationUrl}`);
  const code = new URL(location).searchParams.get("code");
  assert.ok(code);
  return code;
}

async function authorized(fake: FakeMcpServer, current: McpOAuthState = {}): Promise<McpOAuthState> {
  const begun = await beginMcpAuthorization({ serverUrl: fake.url, redirectUrl, state: "st", current, options: open });
  return finishMcpAuthorization({ current: begun.next, code: await approve(begun.authorizationUrl), codeVerifier: begun.codeVerifier, redirectUrl, options: open });
}

/** A lock like withMcpOAuthLock: one holder at a time, persisting next. */
function memoryLock(initial: McpOAuthState) {
  let stored = initial;
  let chain: Promise<unknown> = Promise.resolve();
  const lock = <T>(fn: (current: McpOAuthState) => Promise<{ value: T; next?: McpOAuthState }>): Promise<T> => {
    const run = chain.then(async () => {
      const { value, next } = await fn(stored);
      if (next) stored = next;
      return value;
    });
    chain = run.catch(() => undefined);
    return run;
  };
  return { lock, current: () => stored };
}

test("authorizes with dynamic registration, PKCE and a resource indicator, then connects with the token", async () => {
  const fake = await startFakeMcpServer({ tools: [{ name: "whoami" }], oauth: {} });
  try {
    const unauthenticated = await probeMcpServer({ url: fake.url, headers: {} }, open);
    assert.equal(!unauthenticated.ok && unauthenticated.error, "unauthorized");

    const begun = await beginMcpAuthorization({ serverUrl: fake.url, redirectUrl, state: "state-1", current: {}, options: open });
    assert.equal(fake.oauth!.registrations.length, 1);
    assert.deepEqual(fake.oauth!.registrations[0]!.redirect_uris, [redirectUrl]);
    assert.equal(fake.oauth!.registrations[0]!.token_endpoint_auth_method, "none");
    const query = new URL(begun.authorizationUrl).searchParams;
    assert.equal(query.get("client_id"), "fake-client-1");
    assert.equal(query.get("code_challenge_method"), "S256");
    assert.equal(query.get("state"), "state-1");
    assert.equal(query.get("resource"), fake.url);
    assert.equal(query.get("scope"), "mcp");
    assert.ok(begun.next.pending);
    assert.equal(begun.next.grant, undefined);

    const state = await finishMcpAuthorization({ current: begun.next, code: await approve(begun.authorizationUrl), codeVerifier: begun.codeVerifier, redirectUrl, options: open });
    assert.equal(state.pending, undefined);
    assert.match(state.grant!.tokens.accessToken, /^fake-access-/);
    assert.ok(state.grant!.tokens.refreshToken);
    assert.ok(state.grant!.tokens.expiresAt! > Date.now());

    const session = await McpSession.open({ url: fake.url, headers: { Authorization: `Bearer ${state.grant!.tokens.accessToken}` } }, open);
    try {
      assert.deepEqual((await session.listTools()).map((tool) => tool.name), ["whoami"]);
    } finally {
      await session.close();
    }

    await assert.rejects(
      () => finishMcpAuthorization({ current: begun.next, code: "fake-code-unknown", codeVerifier: begun.codeVerifier, redirectUrl, options: open }),
      (error: unknown) => error instanceof McpOAuthError && error.code === "token_failed",
    );

    // HTTPS deployments also send Waka's site and logo, so the authorization page can show who is asking.
    assert.equal(fake.oauth!.registrations[0]!.logo_uri, undefined);
    await beginMcpAuthorization({
      serverUrl: fake.url,
      redirectUrl,
      state: "state-2",
      current: {},
      clientUri: "https://waka.example",
      logoUri: "https://waka.example/apple-icon.png",
      options: open,
    });
    assert.equal(fake.oauth!.registrations[1]!.client_name, "Setall");
    assert.equal(fake.oauth!.registrations[1]!.client_uri, "https://waka.example");
    assert.equal(fake.oauth!.registrations[1]!.logo_uri, "https://waka.example/apple-icon.png");
  } finally {
    await fake.close();
  }
});

test("refreshes an expiring token once under the lock, even when two callers ask at the same time", async () => {
  const fake = await startFakeMcpServer({ tools: [], oauth: { accessTokenTtlSeconds: 3600 } });
  try {
    const store = memoryLock(await authorized(fake));
    const first = store.current().grant!.tokens.accessToken;
    assert.equal(await freshMcpAccessToken({ lock: store.lock, options: open }), first);
    assert.equal(fake.oauth!.refreshes, 0);
    const refreshed = await freshMcpAccessToken({ lock: store.lock, options: open, now: () => Date.now() + 3_600_000 });
    assert.notEqual(refreshed, first);
    assert.equal(fake.oauth!.refreshes, 1);

    const [a, b] = await Promise.all([
      freshMcpAccessToken({ lock: store.lock, rejected: refreshed, options: open }),
      freshMcpAccessToken({ lock: store.lock, rejected: refreshed, options: open }),
    ]);
    assert.equal(a, b);
    assert.notEqual(a, refreshed);
    assert.equal(fake.oauth!.refreshes, 2);
  } finally {
    await fake.close();
  }
});

test("drops the grant when the authorization server refuses the refresh token", async () => {
  const fake = await startFakeMcpServer({ tools: [], oauth: {} });
  try {
    const store = memoryLock(await authorized(fake));
    const token = store.current().grant!.tokens.accessToken;
    assert.equal(await freshMcpAccessToken({ lock: store.lock, options: open }), token);
    fake.oauth!.revoke();
    await assert.rejects(
      () => freshMcpAccessToken({ lock: store.lock, rejected: token, options: open }),
      (error: unknown) => error instanceof McpOAuthError && error.code === "not_authorized",
    );
    assert.equal(store.current().grant, undefined);
  } finally {
    await fake.close();
  }
});

test("uses Setall's client ID metadata document when supported, and refuses servers that support no way of registering", async () => {
  const closed = await startFakeMcpServer({ tools: [], oauth: { dynamicRegistration: false } });
  const cimd = await startFakeMcpServer({ tools: [], oauth: { clientIdMetadataDocuments: true } });
  try {
    await assert.rejects(
      () => beginMcpAuthorization({ serverUrl: closed.url, redirectUrl, state: "s", current: {}, options: open }),
      (error: unknown) => error instanceof McpOAuthError && error.code === "registration_unsupported",
    );
    assert.equal(closed.oauth!.registrations.length, 0);

    const begun = await beginMcpAuthorization({ serverUrl: cimd.url, redirectUrl, state: "s", current: {}, clientMetadataUrl: "https://waka.example/oauth/mcp-client", options: open });
    assert.equal(new URL(begun.authorizationUrl).searchParams.get("client_id"), "https://waka.example/oauth/mcp-client");
    assert.equal(cimd.oauth!.registrations.length, 0);
  } finally {
    await closed.close();
    await cimd.close();
  }
});

test("refuses private and plain-HTTP addresses unless the private network is allowed", async () => {
  const fake = await startFakeMcpServer({ tools: [], oauth: {} });
  try {
    await assert.rejects(
      () => beginMcpAuthorization({ serverUrl: fake.url, redirectUrl, state: "s", current: {} }),
      (error: unknown) => error instanceof McpOAuthError && error.code === "invalid_url",
    );
    await assert.rejects(
      () => beginMcpAuthorization({ serverUrl: fake.url.replace("http:", "https:"), redirectUrl, state: "s", current: {} }),
      (error: unknown) => error instanceof McpOAuthError && error.code === "blocked_address",
    );
    assert.equal(fake.oauth!.registrations.length, 0);
  } finally {
    await fake.close();
  }
});

test("refuses authorization servers whose issuer or endpoints belong to another server, and checks the callback issuer", async () => {
  const tools: never[] = [];
  const mismatched = await startFakeMcpServer({ tools, oauth: { metadata: () => ({ issuer: "https://other.example" }) } });
  const slashed = await startFakeMcpServer({ tools, oauth: { metadata: (base) => ({ issuer: base + "/" }) } });
  const foreignToken = await startFakeMcpServer({ tools, oauth: { metadata: () => ({ token_endpoint: "https://attacker.example/token" }) } });
  const foreignAuthorize = await startFakeMcpServer({ tools, oauth: { metadata: () => ({ authorization_endpoint: "https://victim.example/authorize" }) } });
  const advertisesIss = await startFakeMcpServer({ tools, oauth: { metadata: () => ({ authorization_response_iss_parameter_supported: true }) } });
  try {
    for (const fake of [mismatched, slashed, foreignToken, foreignAuthorize]) {
      await assert.rejects(
        () => beginMcpAuthorization({ serverUrl: fake.url, redirectUrl, state: "s", current: {}, options: open }),
        (error: unknown) => error instanceof McpOAuthError && error.code === "discovery_failed",
      );
    }

    const begun = await beginMcpAuthorization({ serverUrl: advertisesIss.url, redirectUrl, state: "s", current: {}, options: open });
    const code = await approve(begun.authorizationUrl);
    const finish = (iss?: string) => finishMcpAuthorization({ current: begun.next, code, codeVerifier: begun.codeVerifier, redirectUrl, iss, options: open });
    const issuer = new URL(advertisesIss.url).origin;
    // A response that names another issuer (even one differing only by a trailing slash, or empty), or omits iss when
    // the server says it sends one, is refused before any token request.
    for (const iss of ["https://other.example", issuer + "/", "", undefined]) {
      await assert.rejects(() => finish(iss), (error: unknown) => error instanceof McpOAuthError && error.code === "token_failed");
    }
    assert.ok((await finish(issuer)).grant);
  } finally {
    await Promise.all([mismatched, slashed, foreignToken, foreignAuthorize, advertisesIss].map((fake) => fake.close()));
  }
});

test("reads only well-formed state and drops everything else", () => {
  assert.deepEqual(readMcpOAuthState(null), {});
  assert.deepEqual(readMcpOAuthState({ manualClient: { client_id: "c" }, grant: { client: {} }, extra: 1 }), {});
  const state = readMcpOAuthState({
    grant: { authorizationServer: "https://as.example", client: { client_id: "c" }, tokens: { accessToken: "a", expiresAt: 5, junk: true } },
  });
  assert.deepEqual(state, {
    grant: { authorizationServer: "https://as.example", client: { client_id: "c" }, tokens: { accessToken: "a", tokenType: "Bearer", expiresAt: 5 } },
  });
  assert.ok(new McpClientError("unauthorized", "x"));
});

test("a registered client signs in without dynamic registration and keeps its secret off the consent URL", async () => {
  const fake = await startFakeMcpServer({ tools: [], oauth: { dynamicRegistration: false } });
  try {
    const client = { clientId: "registered-app", clientSecret: "fixture-only" };
    const begun = await beginMcpAuthorization({ serverUrl: fake.url, redirectUrl, state: "s", current: {}, registeredClient: client, options: open });
    assert.equal(new URL(begun.authorizationUrl).searchParams.get("client_id"), client.clientId);
    assert.ok(!begun.authorizationUrl.includes(client.clientSecret));
    assert.equal(fake.oauth!.registrations.length, 0);
    const current = await finishMcpAuthorization({ current: begun.next, code: await approve(begun.authorizationUrl),
      codeVerifier: begun.codeVerifier, redirectUrl, options: open });
    assert.ok(current.grant?.tokens.accessToken);
    assert.equal(current.grant?.client.client_id, client.clientId);
    assert.equal(current.grant?.client.client_secret, client.clientSecret);
  } finally {
    await fake.close();
  }
});
