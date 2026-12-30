import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { docHostname } from "./doc-hostname";
import { docDomainSettings, vercelDomains } from "./doc-vercel";

test("only bare IDNA DNS names outside deployment hosts are eligible", () => {
  const env = {
    WAKA_SITES_DOMAIN: "sites.example.org", BETTER_AUTH_URL: "https://app.example.org:8443", WAKA_DOCS_PUBLIC_ORIGIN: "https://docs.example.org",
    VERCEL_PROJECT_PRODUCTION_URL: "www.example.org", VERCEL_BRANCH_URL: "branch.example.org", VERCEL_URL: "build.example.org",
  };
  assert.equal(docHostname("Bücher.Example.", env), "xn--bcher-kva.example");
  assert.equal(docHostname("例子。测试", env), "xn--fsqu00a.xn--0zwm56d");
  assert.equal(docHostname("notvercel.app", env), "notvercel.app");
  assert.equal(docHostname("myapp.example.org", env), "myapp.example.org");
  for (const name of ["", "LOCALHOST", "x.localhost", "a", "127.1", "0x7f000001", "127.0.0.1.", "2130706433",
    "[::1]", "::ffff:192.0.2.1", "a.example:443", "https://a.example", "*.example.com", "user@a.example",
    "a.example/", "a.example\\bad", "a.example?x", "a.example#x", "a.example\n", "ab\tc.example", "a.example%2f",
    "x..example", ".example.org", "a.example..", "a-.org", "-a.org", "_foo.bar", "xn--.example", "a.exam ple",
    "a.example,b.example", "A.VERCEL.APP.", "vercel.app", "APP.EXAMPLE.ORG.", "docs.example.org", "www.example.org", "login.app.example.org", "a.b.docs.example.org",
    "branch.example.org", "build.example.org", "x.sites.example.org", "sites.example.org", "a".repeat(64) + ".org", ("a".repeat(61) + ".").repeat(4) + "x"]) {
    assert.equal(docHostname(name, env), null, name);
  }
});

test("domain configuration requires all three server settings and an existing secret", () => {
  const env = {
    NODE_ENV: "test", WAKA_DOCS_VERCEL_TOKEN: "fixture", WAKA_DOCS_VERCEL_PROJECT_ID: "prj",
    WAKA_DOCS_VERCEL_TEAM_ID: "team", BETTER_AUTH_SECRET: "test-secret",
  } as const;
  assert.ok(docDomainSettings(env));
  for (const key of Object.keys(env).filter(key => key !== "NODE_ENV")) {
    assert.equal(docDomainSettings({ ...env, [key]: "  " }), null);
  }
  assert.ok(docDomainSettings({ ...env, BETTER_AUTH_SECRET: "", DATABASE_URL: "postgres://user:fixture-password@localhost/db" }));
});

test("project verification, team TXT, routing and HTTPS are independent", async t => {
  const hostname = "reports.example.org";
  const path = "/v9/projects/prj/domains/" + hostname;
  let verified = false, misconfigured = true, verifyCalls = 0, httpsCalls = 0;
  let txt: string[][] = [];
  let https = 0;
  let addStatus = 200, removeStatus = 204, lookupStatus = 404;
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    requests.push(`${req.method} ${url.pathname}`);
    assert.equal(req.headers.authorization, "Bearer fixture");
    assert.equal(url.searchParams.get("teamId"), "team");
    function send(data: unknown, status = 200) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    if (url.pathname === "/v10/projects/prj/domains" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      assert.deepEqual(JSON.parse(body), { name: hostname });
      return send({ name: hostname, verified }, addStatus);
    }
    if (req.method === "DELETE" && url.pathname === path) return send({}, removeStatus);
    if (req.method === "POST" && url.pathname === path + "/verify") {
      verifyCalls++;
      return send({ verified }, verified ? 200 : 400);
    }
    if (url.pathname.startsWith("/v9/projects/prj/domains/")) {
      if (lookupStatus !== 200) return send({}, lookupStatus);
      return send({ name: url.pathname.split("/").at(-1), projectId: "prj", apexName: "example.org", verified,
        verification: [{ type: "TXT", domain: "_vercel.example.org", value: "challenge" }] });
    }
    if (url.pathname.startsWith("/v6/domains/")) {
      assert.equal(url.searchParams.get("projectIdOrName"), "prj");
      return send({ misconfigured, configuredBy: "CNAME", recommendedIPv4: [{ rank: 1, value: ["192.0.2.1"] }],
        recommendedCNAME: [{ rank: 2, value: "backup.example." }, { rank: 1, value: "preferred.example." }] });
    }
    return send({}, 500);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = vercelDomains({ token: "fixture", projectId: "prj", teamId: "team", secret: "test-secret" },
    (input, init) => {
      const url = new URL(String(input));
      if (url.href === `https://${hostname}/robots.txt`) {
        httpsCalls++;
        assert.equal(new Headers(init?.headers).has("authorization"), false, "the token never leaves the Vercel API");
        return https ? Promise.resolve(new Response(null, { status: https })) : Promise.reject(new TypeError("fetch failed"));
      }
      assert.equal(url.origin, "https://api.vercel.com");
      return fetch(`http://127.0.0.1:${address.port}${url.pathname}${url.search}`, init);
    }, async name => {
      assert.ok(name.startsWith("_waka."));
      return txt;
    });
  assert.equal(await client.exists(hostname), false);
  lookupStatus = 503;
  await assert.rejects(client.exists(hostname), /503/);
  lookupStatus = 200;
  assert.equal(await client.exists(hostname), true);
  assert.equal(await client.add(hostname), true);
  addStatus = 409;
  assert.equal(await client.add(hostname), false);
  const pending = await client.inspect(hostname, "first", true);
  assert.equal(pending.status, "pending");
  const proof = pending.records[0];
  assert.equal(proof.name, "_waka." + hostname);
  assert.match(proof.value, /^[a-f0-9]{64}$/);
  assert.deepEqual(pending.records.slice(1), [
    { type: "CNAME", name: hostname, value: "preferred.example." },
    { type: "TXT", name: "_vercel.example.org", value: "challenge" },
  ]);
  assert.equal(verifyCalls, 0);
  txt = [[proof.value.slice(0, 16), proof.value.slice(16)]];
  assert.equal((await client.inspect(hostname, "first", true)).status, "pending");
  assert.equal(verifyCalls, 1);
  verified = true;
  assert.equal((await client.inspect(hostname, "first", true)).status, "pending");
  misconfigured = false;
  assert.equal((await client.inspect(hostname, "second", true)).status, "pending");
  const apex = await client.inspect("example.org", "first", true);
  assert.equal(apex.status, "pending");
  assert.deepEqual(apex.records[1], { type: "A", name: "example.org", value: "192.0.2.1" });
  assert.equal(httpsCalls, 0);
  assert.equal((await client.inspect(hostname, "first", true)).status, "issuing", "no certificate yet does not undo verification");
  https = 526;
  assert.equal((await client.inspect(hostname, "first", true)).status, "issuing", "a proxy in front answers before Vercel has a certificate");
  https = 404;
  assert.equal((await client.inspect(hostname, "first", false)).status, "live");
  assert.equal(httpsCalls, 3);
  removeStatus = 503;
  await assert.rejects(client.remove(hostname), /removal failed/);
  removeStatus = 404;
  await client.remove(hostname);
  assert.equal(requests.at(-1), "DELETE " + path);
});
