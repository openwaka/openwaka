import { sitePreviewUrl, siteUrl } from "@waka/db";
import assert from "node:assert/strict";
import { test } from "node:test";
import { siteHosting, siteSettings, sitesEnabled, sitesEnabledForOrg, sitesMaxPerOrg } from "./site-hosting";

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

test("sitesEnabledForOrg supports paid rollout mode and sitesMaxPerOrg parses optional per-team cap", async () => {
  const base = { WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team", WAKA_SITES_NEON_API_KEY: "fake", WAKA_SITES_NEON_ORG_ID: "org" };
  let checkedPaid = 0;
  const checkPaid = async (orgId: string) => { checkedPaid += 1; return orgId === "paid-org"; };

  // With billing on and WAKA_SITES_ORGS=paid, only paid teams (and any explicit allowlist entries) are enabled.
  const paidEnv = { ...base, WAKA_BILLING: "1", WAKA_SITES_ORGS: "paid,allow-org" };
  assert.equal(await sitesEnabledForOrg("allow-org", paidEnv, checkPaid), true);
  assert.equal(checkedPaid, 0, "explicit allowlist skips DB paid check");
  assert.equal(await sitesEnabledForOrg("paid-org", paidEnv, checkPaid), true);
  assert.equal(await sitesEnabledForOrg("free-org", paidEnv, checkPaid), false);
  assert.equal(checkedPaid, 2);

  // With billing off, WAKA_SITES_ORGS=paid enables all teams without querying billing.
  assert.equal(await sitesEnabledForOrg("free-org", { ...base, WAKA_SITES_ORGS: "paid" }, checkPaid), true);
  assert.equal(checkedPaid, 2);

  // Missing provider settings always disable Sites.
  assert.equal(await sitesEnabledForOrg("paid-org", { ...paidEnv, WAKA_SITES_VERCEL_TOKEN: "" }, checkPaid), false);

  // Per-team cap parsing.
  assert.equal(sitesMaxPerOrg({}), null);
  assert.equal(sitesMaxPerOrg({ WAKA_SITES_MAX_PER_ORG: "" }), null);
  assert.equal(sitesMaxPerOrg({ WAKA_SITES_MAX_PER_ORG: "0" }), null);
  assert.equal(sitesMaxPerOrg({ WAKA_SITES_MAX_PER_ORG: "-2" }), null);
  assert.equal(sitesMaxPerOrg({ WAKA_SITES_MAX_PER_ORG: "abc" }), null);
  assert.equal(sitesMaxPerOrg({ WAKA_SITES_MAX_PER_ORG: " 5 " }), 5);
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
  await assert.rejects(hosting.neon.setAuthAppName(doc, "Client Portal"), /Unexpected/);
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
  let created = false, auth = false, domains = false, email: unknown;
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
    if (path === "email_and_password") email = JSON.parse(String(init?.body));
    if (path === "domains") {
      if (!domains) { domains = true; return new Response(null, { status: 503 }); }
      assert.equal(init?.method, "GET");
      return reply({ domains: [{ domain: "https://" + name + ".vercel.app" }] });
    }
    return reply({ providers: [] });
  });
  await assert.rejects(hosting.neon.create(doc), /503/);
  assert.equal(await hosting.neon.create(doc), "https://auth.example");
  // Neon answers 404 to email-code requests while email sign-in is off. With sign-up on, anyone could set a password for an invited address.
  assert.deepEqual(email, { enabled: true, disable_sign_up: true, email_verification_method: "otp", require_email_verification: true });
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

test("preview hosting forks a Neon preview branch, retries on 423 lock, deploys preview env and cleans up alias and branch", async () => {
  let hasPreview = true, createAttempts = 0;
  const deleted: string[] = [];
  const aliased: string[] = [];
  const host = siteHosting(settings, async (url, init) => {
    const parsed = new URL(String(url));
    const path = parsed.pathname;
    if (parsed.hostname === "waka-prev-test-id.vercel.app" && path === "/sign-in") return new Response(null, { status: 200 });
    if (init?.method === "DELETE") {
      deleted.push(parsed.hostname + path);
      if (path.includes("/branches/")) hasPreview = false;
      return new Response(null, { status: 200 });
    }
    if (parsed.hostname === "console.neon.tech") {
      if (path.endsWith("/branches") && init?.method === "POST") {
        if (createAttempts++ === 0) return new Response(null, { status: 423 });
        hasPreview = true;
        return reply({ branch: { id: "prev-new", name: "preview", default: false } });
      }
      if (path.endsWith("/branches")) {
        return reply({ branches: [{ id: "main-b", name: "main", default: true }, ...(hasPreview ? [{ id: "prev-old", name: "preview", default: false }] : [])] });
      }
      if (path.endsWith("/connection_uri")) return reply({ uri: "postgres://user:pass@preview.neon.tech/neondb" });
      if (path.endsWith("/auth")) return reply({ auth_provider: "better_auth", base_url: "https://preview-auth.example" });
      if (path.endsWith("/domains")) return reply({ domains: [{ domain: "https://waka-prev-test-id.vercel.app" }] });
      if (path.endsWith("/oauth_providers")) return reply({ providers: [] });
      if (path.endsWith("/projects")) return reply({ projects: [project] });
      return reply({ project });
    }
    if (path.endsWith("/env")) {
      const vars = JSON.parse(String(init?.body)) as { key: string; target: string[] }[];
      assert.ok(vars.every(v => v.target.length === 1 && v.target[0] === "preview"));
    }
    if (path.endsWith("/deployments")) {
      assert.equal(JSON.parse(String(init?.body)).target, undefined);
      return reply({ id: "prev-build", projectId: project.id, name, readyState: "READY" });
    }
    if (path.endsWith("/aliases")) {
      const alias = JSON.parse(String(init?.body)).alias as string;
      aliased.push(alias);
      return reply({ alias });
    }
    return reply(project);
  });

  const created = await host.neon.createPreview(doc);
  assert.equal(createAttempts, 2, "retries Neon 423 lock");
  assert.equal(created.auth, "https://preview-auth.example");
  assert.ok(deleted.includes("console.neon.tech/api/v2/projects/pid/branches/prev-old"), "replaces stale preview branch");
  const deployed = await host.deployPreview(doc, [], { WAKA_SITE_PREVIEW: "1", DATABASE_URL: created.uri });
  assert.deepEqual(deployed, { deploymentId: "prev-build", url: "https://waka-prev-test-id.vercel.app" });
  assert.deepEqual(aliased, ["waka-prev-test-id.vercel.app"]);
  await host.removePreview(doc, deployed.deploymentId);
  assert.ok(deleted.includes("api.vercel.com/v2/aliases/waka-prev-test-id.vercel.app"));
  assert.ok(deleted.includes("api.vercel.com/v13/deployments/prev-build"));
  assert.ok(deleted.includes("console.neon.tech/api/v2/projects/pid/branches/prev-old"));
});

test("setAuthAppName patches Neon Auth config for production and preview without renaming the Neon project", async () => {
  const patches: { path: string; body: unknown }[] = [];
  let lockAttempts = 0;
  const host = siteHosting(settings, async (url, init) => {
    const parsed = new URL(String(url));
    const path = parsed.pathname;
    if (path.endsWith("/projects")) return reply({ projects: [project] });
    if (path.endsWith("/pid")) return reply({ project });
    if (path.endsWith("/branches")) {
      return reply({
        branches: [
          { id: "main-b", name: "main", default: true },
          { id: "prev-b", name: "preview", default: false },
        ],
      });
    }
    if (path.endsWith("/auth/config") && init?.method === "PATCH") {
      if (lockAttempts++ === 0) return new Response(null, { status: 423 });
      const body = JSON.parse(String(init.body));
      patches.push({ path, body });
      return reply(body);
    }
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${path}`);
  });

  await host.neon.setAuthAppName(doc, "  Client Portal  ", "production");
  await host.neon.setAuthAppName(doc, "Client Portal", "preview");
  await host.neon.setAuthAppName(doc, "   ", "production");
  const overlong = "A".repeat(300);
  await host.neon.setAuthAppName(doc, overlong, "production");

  assert.equal(lockAttempts, 4, "retries Neon 423 lock on auth/config PATCH");
  assert.deepEqual(patches, [
    { path: "/api/v2/projects/pid/branches/main-b/auth/config", body: { name: "Client Portal" } },
    { path: "/api/v2/projects/pid/branches/prev-b/auth/config", body: { name: "Client Portal" } },
    { path: "/api/v2/projects/pid/branches/main-b/auth/config", body: { name: "A".repeat(256) } },
  ]);
});

const uuid = "00000000-1234-4321-8888-123456789abc";
const oldOrigin = `https://waka-site-${uuid}.vercel.app`;

test("Site URLs encode every UUID bit, preserve old aliases and leave previews on Vercel", () => {
  assert.equal(siteUrl(uuid, ""), oldOrigin);
  assert.equal(sitePreviewUrl(uuid), `https://waka-prev-${uuid}.vercel.app`);
  const url = siteUrl(uuid, "OpenWaka.AI.");
  assert.match(url, /^https:\/\/[a-z0-9]{25}\.openwaka\.ai$/);
  assert.equal(url, siteUrl(uuid, "openwaka.ai"));
  assert.notEqual(url, siteUrl(uuid.slice(0, -1) + "d", "openwaka.ai"));
  assert.throws(() => siteUrl("admin", "openwaka.ai"));
  for (const bad of ["https://example.org", "*.example.org", "vercel.app", "localhost", "127.0.0.1"])
    assert.throws(() => siteUrl(uuid, bad));
});

test("backfill verifies both aliases, trusts both origins and installs mail once without deploying", async () => {
  const env = { WAKA_SITES_DOMAIN: "sites.example.org", BETTER_AUTH_URL: "https://app.example.org",
    RESEND_API_KEY: "fake", RESEND_EMAIL_DOMAIN: "example.org" };
  const live = { ...project, name: "waka-site-" + uuid, targets: { production: { id: "existing" } } };
  const url = siteUrl(uuid, env.WAKA_SITES_DOMAIN);
  const alias = { name: new URL(url).hostname, projectId: live.id, verified: false };
  const domains: string[] = [], checks: string[] = [];
  let added = false, verifies = 0, ready = false, writes = 0, keys = 0;
  let webhook = { enabled: false };
  const request: typeof fetch = async (input, init) => {
    const { hostname, pathname: path, origin } = new URL(String(input));
    if (path === "/sign-in") { checks.push(origin); return new Response(null); }
    if (hostname === "api.vercel.com") {
      if (path.endsWith("/domains/" + new URL(oldOrigin).hostname))
        return reply({ ...alias, name: new URL(oldOrigin).hostname, verified: true });
      if (path.endsWith("/domains/" + alias.name)) return added ? reply(alias) : new Response(null, { status: 404 });
      if (path.endsWith("/domains")) {
        assert.deepEqual(JSON.parse(String(init?.body)), { name: alias.name });
        added = true;
        return new Response(null, { status: 409 });
      }
      if (path === "/v9/projects/pid/domains/" + alias.name + "/verify") {
        assert.equal(init?.method, "POST");
        verifies++;
        alias.verified = ready;
        return reply(alias);
      }
      assert.equal(init?.method, "GET");
      assert.ok(path.endsWith(live.name));
      return reply(live);
    }
    if (path.endsWith("/projects")) return reply({ projects: [live] });
    if (path.endsWith("/pid")) return reply({ project: live });
    if (path.endsWith("/branches")) return reply({ branches: [{ id: "main-b", default: true }] });
    if (path.endsWith("/auth/domains")) {
      if (init?.method === "POST") domains.push(JSON.parse(String(init.body)).domain);
      return reply({ domains: domains.map(domain => ({ domain })) });
    }
    if (path.endsWith("/auth")) return reply({ auth_provider: "better_auth", base_url: "https://ep-test.example/auth" });
    if (path === "/auth/.well-known/jwks.json") { keys++; return reply({ keys: [] }); }
    assert.ok(path.endsWith("/branches/main-b/auth/webhooks"), path);
    if (init?.method === "PUT") {
      assert.equal(keys, 1);
      webhook = JSON.parse(String(init.body));
      writes++;
    }
    return reply(webhook);
  };
  const host = siteHosting(settings, request, env);
  await assert.rejects(host.backfill(uuid), /wildcard DNS/);
  assert.deepEqual(domains, []);
  ready = true;
  await siteHosting(settings, request, { WAKA_SITES_DOMAIN: env.WAKA_SITES_DOMAIN }).backfill(uuid);
  assert.equal(writes, 0);
  await host.backfill(uuid);
  await host.backfill(uuid);
  assert.equal(verifies, 2);
  assert.deepEqual(domains, [oldOrigin, url]);
  assert.deepEqual(checks, [oldOrigin, url, oldOrigin, url, oldOrigin, url]);
  assert.equal(writes, 1);
  assert.deepEqual(webhook, { enabled: true, webhook_url: env.BETTER_AUTH_URL + "/api/sites/" + uuid + "/otp",
    enabled_events: ["send.otp"], timeout_seconds: 10 });
  await host.mail(uuid, false);
  assert.deepEqual(webhook, { enabled: false });
});
