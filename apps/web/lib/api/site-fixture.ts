import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { randomBytes } from "node:crypto";
import { db, siteDatabase } from "@waka/db";
import { TestClient, MemoryBlobStore } from "@waka/db/testing";
import starter from "../generated/site-starter.json";
import { publishSite } from "./sites";

export const members = { path: "migrations/001_members.sql", bytes: Buffer.from(starter["migrations/001_members.sql"], "base64") };
export async function separateDatabase(t: TestContext) {
  const uri = new URL(process.env.DATABASE_URL!);
  assert.match(uri.pathname, /^\/waka_test_/);
  const name = "waka_test_site_" + randomBytes(5).toString("hex");
  await db.$client.query("CREATE DATABASE " + name);
  t.after(async () => {
    await db.$client.query("DROP DATABASE " + name);
    await db.$client.query(`DROP ROLE IF EXISTS site_app_${name}, site_schema_${name}`);
  });
  uri.pathname = "/" + name;
  return uri.toString();
}

export async function testSite(t: TestContext, organizationId: string, userId: string) {
  const uri = await separateDatabase(t);
  const actor = { organizationId, userId };
  const blobs = new MemoryBlobStore();
  const original = process.env;
  process.env = { ...original, CHANNEL_SECRET_KEY: original.CHANNEL_SECRET_KEY || "site-test-channel-key", WAKA_SITES_ORGS: organizationId, WAKA_SITES_NEON_ORG_ID: "org",
    WAKA_SITES_NEON_API_KEY: "fake", WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team" };
  t.after(() => { process.env = original; });
  let name = "";
  const calls = { projects: true, builds: 0, fail: false, removalError: false, removed: [] as string[] };
  const fallback = globalThis.fetch;
  globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const { hostname, pathname, searchParams } = new URL(url instanceof Request ? url.url : url);
    if (hostname.endsWith(".vercel.app")) return new Response(null);
    if (hostname !== "api.vercel.com" && hostname !== "console.neon.tech") return fallback(url, init);
    if (searchParams.has("search")) name = searchParams.get("search")!;
    const project = { id: "project", name, org_id: "org", oidcTokenConfig: { enabled: false }, ssoProtection: null,
      targets: { production: { id: "build" } } };
    if (init?.method === "DELETE") {
      if (calls.removalError) return new Response(null, { status: 503 });
      calls.removed.push(hostname);
      return new Response(null, { status: 404 });
    }
    if (hostname === "console.neon.tech") return Response.json({
      project, projects: calls.projects ? [project] : [], branches: [{ default: true, id: "branch" }], uri, base_url: "https://auth.example",
      auth_provider: "better_auth", domains: [{ domain: "https://" + name + ".vercel.app" }], providers: [],
    });
    if (pathname.includes("/domains/")) return Response.json({ projectId: "project", name: name + ".vercel.app", verified: true });
    if (pathname.endsWith("/env")) {
      const env = JSON.parse(String(init?.body)) as { key: string; type: string; value: string }[];
      assert.ok(env.every(v => v.type === "sensitive"));
      assert.ok(env.some(v => v.key === "WAKA_EVENT_URL" && v.value.endsWith("/site_" + name.slice("waka-site-".length))));
      assert.ok(env.some(v => v.key === "WAKA_EVENT_SECRET" && v.value.length > 32));
      assert.ok(env.some(v => v.key === "DATABASE_URL" && new URL(v.value).username.startsWith("site_app")));
    }
    if (pathname.endsWith("/deployments")) {
      calls.builds++;
      return Response.json({ id: "build", name, projectId: "project", readyState: calls.fail ? "ERROR" : "READY" });
    }
    if (pathname.endsWith("/events")) return Response.json([{ payload: { text: "compile failure" } }]);
    return Response.json(project);
  };
  t.after(() => { globalThis.fetch = fallback; });
  const page = { path: "app/page.tsx", bytes: Buffer.from("export default async function Page(){ await requireMember(); return null; }") };
  const publish = (files = [page]) => publishSite({ actor, blobs, title: "Test Site", files });
  async function member(email: string) {
    const client = new TestClient({ connectionString: siteDatabase(uri).connection });
    await client.connect();
    try { return (await client.query("SELECT role, account FROM waka_private.lookup_member($1)", [email])).rows[0]; }
    finally { await client.end(); }
  }
  return { actor, blobs, page, publish, member, calls, uri };
}
