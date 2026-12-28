import assert from "node:assert/strict";
import { test } from "node:test";
import { siteHosting, siteSettings, sitesEnabled } from "./site-hosting";

const settings = { key: "fake", token: "fake", team: "team", org: "org" };
const doc = "test-id", name = "waka-site-test-id";
const project = { id: "pid", name, org_id: "org", oidcTokenConfig: { enabled: false }, ssoProtection: null };
const reply = (x: unknown) => Response.json(x);
test("Site hosting is opt-in per team and requires all credentials", () => {
  const env = { WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team", WAKA_SITES_NEON_API_KEY: "fake",
    WAKA_SITES_NEON_ORG_ID: "org", WAKA_SITES_ORGS: " a, b " };
  assert.deepEqual(siteSettings(env), settings);
  assert.equal(sitesEnabled("b", env), true);
  assert.equal(sitesEnabled("c", env), false);
  assert.equal(sitesEnabled("a", { ...env, WAKA_SITES_NEON_API_KEY: "" }), false);
  assert.equal(sitesEnabled("c", { ...env, WAKA_SITES_ORGS: "*" }), true);
});

test("a stale lookup can never write to or remove a differently named project", async () => {
  const writes: string[] = [];
  const hosting = siteHosting(settings, async (url, init) => {
    if (init?.method !== "GET") writes.push(String(url));
    const wrong = { ...project, name: name + "-old" };
    return reply(String(url).includes("vercel") ? wrong : String(url).includes("search") ? { projects: [wrong, project] } : { project: wrong });
  });
  await assert.rejects(hosting.deploy(doc, [], {}), /Unexpected/);
  await assert.rejects(hosting.remove(doc), /Unexpected/);
  await assert.rejects(hosting.neon.remove(doc), /Unexpected/);
  await assert.rejects(hosting.neon.create(doc), /Unexpected/);
  assert.deepEqual(writes, []);
});

test("Neon warns at 80 projects and refuses new projects at 90", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  for (const count of [79, 80, 90]) {
    const host = siteHosting(settings, async (url, init) => {
      if (String(url).includes("/count")) return reply({ count });
      if (init?.method === "GET") return reply({ projects: [] });
      assert.ok(count < 90);
      return new Response(null, { status: 503 });
    });
    await assert.rejects(host.neon.create(doc), count < 90 ? /503/ : /capacity/);
  }
  assert.deepEqual(warnings.mock.calls.map(c => c.arguments[1]), [{ count: 80 }, { count: 90 }]);
});

test("Neon resumes after enabling auth and keeps the same origin and project", async () => {
  let created = false, auth = false, domains = false;
  const hosting = siteHosting(settings, async (url, init) => {
    const path = new URL(String(url)).pathname.split("/").pop();
    if (path === "projects" && init?.method === "GET") return reply({ projects: created ? [project] : [] });
    if (path === "count") return reply({ count: 3 });
    if (path === "projects") { assert.ok(!created); created = true; return reply({ project }); }
    if (path === "pid") return reply({ project });
    if (path === "branches") return reply({ branches: [{ default: true, id: "branch" }] });
    if (path === "auth") {
      if (init?.method === "POST") { assert.ok(!auth); auth = true; }
      return auth ? reply({ auth_provider: "better_auth", base_url: "https://auth.example" }) : new Response(null, { status: 404 });
    }
    if (path === "domains") {
      if (!domains) { domains = true; return new Response(null, { status: 503 }); }
      assert.equal(init?.method, "GET");
      return reply({ domains: [{ domain: "https://" + name + ".vercel.app" }] });
    }
    return reply({ providers: [] });
  });
  await assert.rejects(hosting.neon.create(doc), /503/);
  assert.equal(await hosting.neon.create(doc), "https://auth.example");
});

test("OIDC and login protection must be verified before sending files or credentials", async () => {
  for (const [patch, error] of [[{ oidcTokenConfig: { enabled: true } }, /OIDC/], [{ oidcTokenConfig: undefined }, /OIDC/],
    [{ ssoProtection: { deploymentType: "all" } }, /login/]] as const) {
    const hosting = siteHosting(settings, async (_, init) => {
      assert.notEqual(init?.method, "POST");
      return reply({ ...project, ...patch });
    });
    await assert.rejects(hosting.deploy(doc, [], {}), error);
  }
});

test("deployment uses sensitive production variables and returns bounded redacted build errors", async () => {
  const hosting = siteHosting(settings, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.includes("/domains/")) return reply({ name: name + ".vercel.app", projectId: project.id, verified: true });
    if (path.endsWith("/env")) {
      assert.deepEqual(JSON.parse(String(init?.body)), [{ key: "KEY", type: "sensitive", value: "dummy", target: ["production"] }]);
    }
    if (path.endsWith("/deployments")) {
      assert.equal(JSON.parse(String(init?.body)).target, "production");
      return reply({ id: "build", projectId: project.id, name, readyState: "ERROR" });
    }
    if (path.endsWith("/events")) return reply([{ payload: { text: "missing export dummy" } }]);
    return reply(project);
  });
  await assert.rejects(hosting.deploy(doc, [], { KEY: "dummy" }), /missing export \[redacted\]/);
});

test("registers the full UUID alias once, waits for DNS and rejects a domain owned elsewhere", async () => {
  const docId = "00000000-1234-4321-8888-123456789abc";
  const name = "waka-site-" + docId, hostname = name + ".vercel.app";
  let domain: unknown, registered = 0, attempts = 0;
  const host = siteHosting(settings, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/domains/" + hostname)) return domain ? reply(domain) : new Response(null, { status: 404 });
    if (path.endsWith("/domains")) {
      assert.equal(path, "/v10/projects/pid/domains");
      assert.deepEqual(JSON.parse(String(init?.body)), { name: hostname });
      if (registered++) return new Response(null, { status: 409 });
      return reply(domain = { name: hostname, projectId: project.id, verified: true });
    }
    if (path.endsWith("/deployments")) return reply({ name, id: "build", projectId: project.id, readyState: "READY" });
    if (path === "/sign-in") return new Response(null, { status: attempts++ === 0 ? 404 : 200 });
    return reply({ ...project, name, targets: { production: { id: "build" } } });
  });
  await host.deploy(docId, [], {});
  await host.deploy(docId, [], {});
  assert.equal(registered, 1);
  assert.equal(attempts, 3);
  domain = { name: hostname, projectId: "another", verified: true };
  await assert.rejects(host.deploy(docId, [], {}), /verify/);
  domain = null;
  await assert.rejects(host.deploy(docId, [], {}), /belongs to another/);
});

test("a deployment after a rollback is promoted, and never reported while an older one is live", async () => {
  for (const status of [201, 409]) {
    let live = "old", checks = 0, pending = 0;
    const promoted: string[] = [];
    const host = siteHosting(settings, async url => {
      const path = new URL(String(url)).pathname;
      if (path.includes("/domains/")) return reply({ name: name + ".vercel.app", projectId: project.id, verified: true });
      if (path.endsWith("/deployments")) return reply({ name, id: "build", projectId: project.id, readyState: "READY" });
      if (path.includes("/promote/")) { promoted.push(path); live = "build"; pending = 2; return new Response(null, { status }); }
      if (path === "/sign-in") { assert.deepEqual([live, pending], ["build", 0]); checks++; return new Response(null, { status: 200 }); }
      const job = live === "old" ? { toDeploymentId: "old", jobStatus: "succeeded" }
        : { toDeploymentId: "build", jobStatus: pending && pending-- ? "pending" : "succeeded" };
      return reply({ ...project, targets: { production: { id: live } }, lastAliasRequest: job });
    });
    await host.deploy(doc, [], {});
    assert.deepEqual(promoted, ["/v10/projects/pid/promote/build"]);
    assert.equal(checks, 1);
  }
});

test("Site hosting resolves projectId and adds or removes Neon Auth trusted domains", async () => {
  const domains: string[] = ["https://" + name + ".vercel.app"];
  let deleteCalls = 0;
  const host = siteHosting(settings, async (url, init) => {
    const parsed = new URL(String(url));
    const path = parsed.pathname;
    if (parsed.hostname === "api.vercel.com") return reply(project);
    if (path.endsWith("/projects")) return reply({ projects: [project] });
    if (path.endsWith("/pid")) return reply({ project });
    if (path.endsWith("/branches")) return reply({ branches: [{ id: "main-b", default: true }] });
    if (path.endsWith("/auth/domains")) {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { domain: string; auth_provider: string };
        assert.equal(body.auth_provider, "better_auth");
        domains.push(body.domain);
        return reply({ domain: body.domain });
      }
      if (init?.method === "DELETE") {
        deleteCalls++;
        const body = JSON.parse(String(init.body)) as { auth_provider: string; domains: { domain: string }[] };
        assert.equal(body.auth_provider, "better_auth");
        for (const item of body.domains) {
          const idx = domains.indexOf(item.domain);
          if (idx >= 0) domains.splice(idx, 1);
        }
        return new Response(null, { status: 204 });
      }
      return reply({ domains: domains.map(domain => ({ domain })) });
    }
    return reply({});
  });
  assert.equal(await host.projectId(doc), "pid");
  await host.neon.addDomain(doc, "https://portal.example.com");
  await host.neon.addDomain(doc, "https://portal.example.com");
  assert.deepEqual(domains, ["https://" + name + ".vercel.app", "https://portal.example.com"]);
  await host.neon.removeDomain(doc, "https://never-added.example.com");
  assert.equal(deleteCalls, 0, "skips DELETE when domain is absent from Neon Auth allowlist");
  await host.neon.removeDomain(doc, "https://portal.example.com");
  assert.equal(deleteCalls, 1);
  assert.deepEqual(domains, ["https://" + name + ".vercel.app"]);
});
