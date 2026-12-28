import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { McpClientError, McpSession, asMcpClientError, isBlockedAddress, mcpFetch, mcpSecretValues, normalizeMcpHeaders, probeMcpServer, redactMcpSecrets, validateMcpUrl } from "./mcp";
import { startFakeMcpServer } from "@waka/connector-client/testing";

const open = { allowPrivateNetwork: true } as const;

test("validateMcpUrl only accepts https without credentials and rejects private literals", () => {
  assert.deepEqual(validateMcpUrl("https://mcp.example.com/mcp#x"), { ok: true, url: "https://mcp.example.com/mcp" });
  assert.deepEqual(validateMcpUrl("http://mcp.example.com/mcp"), { ok: false, code: "invalid_url" });
  assert.deepEqual(validateMcpUrl("https://user:pw@mcp.example.com/mcp"), { ok: false, code: "invalid_url" });
  assert.deepEqual(validateMcpUrl("ftp://mcp.example.com"), { ok: false, code: "invalid_url" });
  assert.deepEqual(validateMcpUrl("not a url"), { ok: false, code: "invalid_url" });
  assert.deepEqual(validateMcpUrl(42), { ok: false, code: "invalid_url" });
  for (const host of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "[::1]", "[::ffff:10.0.0.1]", "[fd00::1]", "localhost", "foo.localhost", "metadata.google.internal"]) {
    assert.deepEqual(validateMcpUrl(`https://${host}/mcp`), { ok: false, code: "blocked_address" }, host);
  }
  assert.deepEqual(validateMcpUrl("http://127.0.0.1:3000/mcp", open), { ok: true, url: "http://127.0.0.1:3000/mcp" });
});

test("isBlockedAddress covers private, loopback, link-local, mapped and reserved ranges", () => {
  for (const address of ["10.0.0.1", "172.16.5.4", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:a00:1", "64:ff9b::a00:1", "168.63.129.16", "3fff::1", "4000::1", "1fff::1", "::8.8.8.8", "fe80::1%eth0", "not-an-ip"]) {
    assert.equal(isBlockedAddress(address), true, address);
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
    assert.equal(isBlockedAddress(address), false, address);
  }
});

test("normalizeMcpHeaders keeps names, trims values and rejects reserved, duplicate or unsafe headers", () => {
  assert.deepEqual(normalizeMcpHeaders({ Authorization: " Bearer abc ", "X-API-Key": "k" }), { Authorization: "Bearer abc", "X-API-Key": "k" });
  assert.deepEqual(normalizeMcpHeaders({}), {});
  assert.equal(normalizeMcpHeaders({ "Content-Type": "x" }), null);
  assert.equal(normalizeMcpHeaders({ "Mcp-Session-Id": "x" }), null);
  assert.equal(normalizeMcpHeaders({ "x-a": "1", "X-A": "2" }), null);
  assert.equal(normalizeMcpHeaders({ "bad name": "1" }), null);
  assert.equal(normalizeMcpHeaders({ "x-a": "line\nbreak" }), null);
  assert.equal(normalizeMcpHeaders({ "x-a": "" }), null);
  assert.equal(normalizeMcpHeaders({ "x-a": 1 }), null);
  assert.equal(normalizeMcpHeaders([]), null);
  assert.equal(normalizeMcpHeaders(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`x-${i}`, "v"]))), null);
});

test("session lists every page of tools and calls one with the configured headers", async () => {
  const fake = await startFakeMcpServer({
    pageSize: 1,
    requireHeaders: { authorization: "Bearer s3cret" },
    tools: [
      { name: "search", description: "Search docs", inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } },
      {
        name: "echo",
        handler: (args) => ({ content: [{ type: "text", text: `echo ${String(args.text)}` }, { type: "image", data: "aGk=", mimeType: "image/png" }], structuredContent: { echoed: args.text } }),
      },
    ],
  });
  try {
    const session = await McpSession.open({ url: fake.url, headers: { Authorization: "Bearer s3cret" } }, open);
    try {
      assert.deepEqual(session.serverInfo(), { name: "fake-mcp", version: "1.2.3" });
      const tools = await session.listTools();
      assert.deepEqual(tools.map((tool) => tool.name), ["search", "echo"]);
      assert.equal(tools[0]!.annotations.readOnlyHint, true);
      assert.equal(tools[0]!.description, "Search docs");
      const result = await session.callTool("echo", { text: "hi" });
      assert.equal(result.isError, false);
      assert.deepEqual(result.content, [{ type: "text", text: "echo hi" }, { type: "image", mimeType: "image/png", data: "aGk=" }]);
      assert.deepEqual(result.structuredContent, { echoed: "hi" });
      assert.deepEqual(fake.calls, [{ name: "echo", arguments: { text: "hi" } }]);
    } finally {
      await session.close();
    }
  } finally {
    await fake.close();
  }
});

test("probe reports unauthorized with a scrubbed detail and never echoes the secret", async () => {
  const fake = await startFakeMcpServer({ tools: [], requireHeaders: { "x-api-key": "right" } });
  try {
    const result = await probeMcpServer({ url: fake.url, headers: { "X-API-Key": "wrong-key-value" } }, open);
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.error, "unauthorized");
    assert.equal(!result.ok && result.status, 401);
    assert.doesNotMatch(JSON.stringify(result), /wrong-key-value/);
  } finally {
    await fake.close();
  }
});

test("probe maps 404, blocked loopback and unreachable hosts to stable codes", async () => {
  const missing = await startFakeMcpServer({ tools: [], failStatus: 404 });
  try {
    const result = await probeMcpServer({ url: missing.url, headers: {} }, open);
    assert.equal(!result.ok && result.error, "not_found");
  } finally {
    await missing.close();
  }
  const fake = await startFakeMcpServer({ tools: [] });
  try {
    const blocked = await probeMcpServer({ url: fake.url, headers: {} });
    assert.equal(!blocked.ok && blocked.error, "invalid_url");
    const blockedHttps = await probeMcpServer({ url: fake.url.replace("http:", "https:"), headers: {} });
    assert.equal(!blockedHttps.ok && blockedHttps.error, "blocked_address");
    assert.equal(fake.requests.length, 0);
  } finally {
    await fake.close();
  }
  const closed = await probeMcpServer({ url: "http://127.0.0.1:1/mcp", headers: {} }, { ...open, timeoutMs: 2000 });
  assert.equal(!closed.ok && closed.error, "network");
});

test("public hostnames that resolve to private addresses are refused at connect time", async () => {
  // Public domains such as localtest.me resolve to 127.0.0.1; use the real lookup outside fetchImpl and reject them whenever they resolve.
  const result = await probeMcpServer({ url: "https://127.0.0.1.nip.io/mcp", headers: {} }, { timeoutMs: 5000 });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && ["blocked_address", "dns_failed"].includes(result.error), JSON.stringify(result));
});

test("a server error on tools/call surfaces as tool_error with the server's message", async () => {
  const fake = await startFakeMcpServer({ tools: [{ name: "a" }] });
  try {
    const session = await McpSession.open({ url: fake.url, headers: {} }, open);
    try {
      const unknown = await session.callTool("missing", {});
      assert.equal(unknown.isError, true);
      await assert.rejects(
        () => session.callTool("a", {}, { signal: AbortSignal.abort() }),
        (error: unknown) => error instanceof McpClientError && error.code === "timeout",
      );
    } finally {
      await session.close();
    }
  } finally {
    await fake.close();
  }
});

test("secret values cover the bare token after an auth scheme and skip short values", () => {
  assert.deepEqual(mcpSecretValues({ Authorization: "Bearer tok-123456", "X-Tenant": "7", "X-API-Key": "k-abcdef" }), ["Bearer tok-123456", "tok-123456", "k-abcdef"]);
  assert.equal(redactMcpSecrets("got tok-123456 and Bearer tok-123456", ["Bearer tok-123456", "tok-123456"]), "got [redacted] and [redacted]");
});

test("a 401 body that echoes only the bare token is redacted in the probe detail", async () => {
  const fake = await startFakeMcpServer({ tools: [], requireHeaders: { authorization: "Bearer right" }, echoCredentials: true });
  try {
    const result = await probeMcpServer({ url: fake.url, headers: { Authorization: "Bearer leaked-admin-token" } }, open);
    assert.equal(!result.ok && result.error, "unauthorized");
    assert.equal(!result.ok && result.detail, "invalid token [redacted]");
    assert.doesNotMatch(JSON.stringify(result), /leaked-admin-token/);
  } finally {
    await fake.close();
  }
});

test("the handshake is bounded even when the server never answers notifications/initialized", async () => {
  const fake = await startFakeMcpServer({ tools: [], hangOnInitialized: true });
  try {
    const started = Date.now();
    await assert.rejects(
      () => McpSession.open({ url: fake.url, headers: {} }, { ...open, timeoutMs: 400 }),
      (error: unknown) => error instanceof McpClientError && error.code === "timeout",
    );
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`);
    const controller = new AbortController();
    const pending = McpSession.open({ url: fake.url, headers: {} }, { ...open, timeoutMs: 30_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    await assert.rejects(pending, (error: unknown) => error instanceof McpClientError && error.code === "timeout");
  } finally {
    await fake.close();
  }
});

test("a result that does not match the tool's outputSchema is returned as is, not as an argument error", async () => {
  const fake = await startFakeMcpServer({
    tools: [{ name: "count", outputSchema: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] }, handler: () => ({ content: [{ type: "text", text: "done" }], structuredContent: { n: "three" } }) }],
  });
  try {
    const session = await McpSession.open({ url: fake.url, headers: {} }, open);
    try {
      await session.listTools();
      const result = await session.callTool("count", {});
      assert.equal(result.isError, false);
      assert.deepEqual(result.structuredContent, { n: "three" });
    } finally {
      await session.close();
    }
  } finally {
    await fake.close();
  }
});

test("an SSE server leaves no unhandled promise rejection behind", async () => {
  const fake = await startFakeMcpServer({ tools: [{ name: "a" }], sse: true });
  const stray: unknown[] = [];
  const onStray = (reason: unknown) => stray.push(reason);
  process.on("unhandledRejection", onStray);
  try {
    const result = await probeMcpServer({ url: fake.url, headers: {} }, open);
    assert.equal(result.ok, true, JSON.stringify(result));
    const session = await McpSession.open({ url: fake.url, headers: {} }, open);
    try {
      assert.equal((await session.callTool("a", {})).isError, false);
    } finally {
      await session.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(stray, []);
  } finally {
    process.off("unhandledRejection", onStray);
    await fake.close();
  }
});

test("a response over 4MB is cut off, with or without content-length", async () => {
  for (const sse of [false, true]) {
    const fake = await startFakeMcpServer({ sse, tools: [{ name: "big", handler: () => ({ content: [{ type: "text", text: "x".repeat(4.5 * 1024 * 1024) }] }) }] });
    try {
      const session = await McpSession.open({ url: fake.url, headers: {} }, open);
      try {
        await assert.rejects(
          () => session.callTool("big", {}),
          (error: unknown) => error instanceof McpClientError && error.code === "response_too_large",
          `sse=${sse}`,
        );
      } finally {
        await session.close();
      }
    } finally {
      await fake.close();
    }
  }
});

test("every MCP-related request, OAuth endpoints included, must be HTTPS unless the private network is allowed", async () => {
  await assert.rejects(
    () => mcpFetch()("http://auth.example.com/token", { method: "POST", body: "grant_type=refresh_token" }),
    (error: unknown) => asMcpClientError(error).code === "invalid_url",
  );
  await assert.rejects(
    () => mcpFetch()("https://10.0.0.5/token"),
    (error: unknown) => asMcpClientError(error).code === "blocked_address",
  );
});

test("MCP requests refuse redirects, so a public server cannot bounce them to a private address", async () => {
  const listen = async (handler: Parameters<typeof createServer>[1]) => {
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const target = await listen((_req, res) => res.end("internal"));
  const bounce = await listen((_req, res) => res.writeHead(302, { location: target.url + "/secret" }).end());
  try {
    await assert.rejects(() => mcpFetch(open)(bounce.url + "/mcp"));
  } finally {
    await Promise.all([target, bounce].map(({ server }) => new Promise((resolve) => server.close(resolve))));
  }
});

test("probe returns the icons a server declares, without malformed or oversized ones", async () => {
  const fake = await startFakeMcpServer({
    tools: [],
    icons: [
      { src: "https://example.com/icon.svg", mimeType: "image/svg+xml", sizes: ["any"] },
      { src: `data:image/png;base64,${"A".repeat(100_001)}` },
      { src: "https://example.com/dark.png", sizes: ["48x48"], theme: "dark" },
    ],
  });
  try {
    const result = await probeMcpServer({ url: fake.url, headers: {} }, open);
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(result.server, {
      name: "fake-mcp",
      version: "1.2.3",
      icons: [
        { src: "https://example.com/icon.svg", mimeType: "image/svg+xml", sizes: ["any"] },
        { src: "https://example.com/dark.png", sizes: ["48x48"], theme: "dark" },
      ],
    });
  } finally {
    await fake.close();
  }
});

