import assert from "node:assert/strict";
import { test } from "node:test";
import { siteHosting, siteSettings } from "./site-hosting";

const settings = { key: "fake", token: "fake", team: "team", org: "org" };
const doc = "test-id", name = "waka-site-test-id";
const project = { id: "pid", name, org_id: "org", oidcTokenConfig: { enabled: false }, ssoProtection: null };
const reply = (x: unknown) => Response.json(x);
test("Site hosting is opt-in per team and requires all credentials", () => {
  const env = { WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team", WAKA_SITES_NEON_API_KEY: "fake",
    WAKA_SITES_NEON_ORG_ID: "org", WAKA_SITES_ORGS: " a, b " };
  assert.deepEqual(siteSettings("b", env), settings);
  assert.equal(siteSettings("c", env), null);
  assert.equal(siteSettings("a", { ...env, WAKA_SITES_NEON_API_KEY: "" }), null);
  assert.deepEqual(siteSettings("c", { ...env, WAKA_SITES_ORGS: "*" }), settings);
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
