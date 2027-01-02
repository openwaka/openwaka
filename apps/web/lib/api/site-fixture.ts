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
  const previewUri = await separateDatabase(t);
  const actor = { organizationId, userId };
  const blobs = new MemoryBlobStore();
  const original = process.env;
  process.env = { ...original, RESEND_API_KEY: "", WAKA_SITES_DOMAIN: "", CHANNEL_SECRET_KEY: original.CHANNEL_SECRET_KEY || "site-test-channel-key", WAKA_SITES_ORGS: organizationId, WAKA_SITES_NEON_ORG_ID: "org",
    WAKA_SITES_NEON_API_KEY: "fake", WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team" };
  t.after(() => { process.env = original; });
  let name = "";
  const calls = {
    aliases: [] as string[], liveChecks: [] as string[], trustedOrigins: [] as string[],
    projects: true, builds: 0, previewBuilds: 0, fail: false, previewFail: false, removalError: false, authConfigFail: false,
    liveDeployment: "" as string, rollbacks: [] as string[], authAppNames: [] as { branch: "production" | "preview"; name: string }[],
    lastDeployTitle: "" as string, lastPreviewTitle: "" as string,
    removed: [] as string[], previewBranch: false, previewAlias: "" as string, removedPreviewBranches: 0, removedAliases: [] as string[],
  };
  const fallback = globalThis.fetch;
  globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const { hostname, pathname, searchParams } = new URL(url instanceof Request ? url.url : url);
    if (hostname.endsWith(".vercel.app") || hostname.endsWith(".sites.example.org")) {
      calls.liveChecks.push(hostname);
      return new Response(null);
    }
    if (hostname !== "api.vercel.com" && hostname !== "console.neon.tech") return fallback(url, init);
    if (searchParams.has("search")) {
      const search = searchParams.get("search")!;
      // Test files share one database. Syncing every Site must not copy another file's members into this Site.
      const owner = await db.query.doc.findFirst({ where: { id: search.slice("waka-site-".length) }, columns: { organizationId: true } });
      if (owner && owner.organizationId !== organizationId) return Response.json({ projects: [] });
      name = search;
    }
    const project = { id: "project", name, org_id: "org", oidcTokenConfig: { enabled: false }, ssoProtection: null,
      targets: { production: calls.liveDeployment ? { id: calls.liveDeployment } : null } };
    if (init?.method === "DELETE") {
      if (calls.removalError) return new Response(null, { status: 503 });
      if (hostname === "console.neon.tech" && pathname.includes("/branches/preview-branch")) {
        calls.previewBranch = false;
        calls.removedPreviewBranches++;
        return new Response(null, { status: 200 });
      }
      if (hostname === "api.vercel.com" && pathname.startsWith("/v2/aliases/")) {
        calls.removedAliases.push(decodeURIComponent(pathname.slice("/v2/aliases/".length)));
        calls.previewAlias = "";
        return new Response(null, { status: 200 });
      }
      if (hostname === "api.vercel.com" && pathname.startsWith("/v13/deployments/")) {
        return new Response(null, { status: 200 });
      }
      calls.removed.push(hostname);
      return new Response(null, { status: 404 });
    }
    if (hostname === "console.neon.tech") {
      if (pathname.endsWith("/branches") && init?.method === "POST") {
        calls.previewBranch = true;
        return Response.json({ branch: { id: "preview-branch", name: "preview", default: false } });
      }
      const isPreviewBranch = searchParams.get("branch_id") === "preview-branch" || pathname.includes("/branches/preview-branch/");
      if (pathname.endsWith("/auth/domains") && init?.method === "POST") {
        calls.trustedOrigins.push(JSON.parse(String(init.body)).domain);
        return Response.json({});
      }
      if (pathname.endsWith("/auth/config") && init?.method === "PATCH") {
        if (calls.authConfigFail) return new Response(null, { status: 503 });
        const body = JSON.parse(String(init.body ?? "{}")) as { name?: string };
        calls.authAppNames.push({ branch: isPreviewBranch ? "preview" : "production", name: body.name ?? "" });
        return Response.json({ name: body.name ?? "" });
      }
      const branches = [
        { default: true, id: "branch", name: "main" },
        ...(calls.previewBranch ? [{ default: false, id: "preview-branch", name: "preview" }] : []),
      ];
      const domain = isPreviewBranch
        ? "https://waka-prev-" + name.slice("waka-site-".length) + ".vercel.app"
        : "https://" + name + ".vercel.app";
      return Response.json({
        project, projects: calls.projects ? [project] : [], branches,
        uri: isPreviewBranch ? previewUri : uri,
        base_url: isPreviewBranch ? "https://preview-auth.example" : "https://auth.example",
        auth_provider: "better_auth", domains: [{ domain }], providers: [],
      });
    }
    if (pathname.includes("/domains/")) {
      const alias = pathname.split("/").pop()!;
      calls.aliases.push(alias);
      return Response.json({ projectId: "project", name: alias, verified: true });
    }
    if (pathname.endsWith("/env")) {
      const env = JSON.parse(String(init?.body)) as { key: string; type: string; value: string; target?: string[] }[];
      assert.ok(env.every(v => v.type === "sensitive"));
      const isPreview = env.every(v => v.target?.includes("preview"));
      const siteTitleEnv = env.find(v => v.key === "WAKA_SITE_TITLE")?.value ?? "";
      if (isPreview) {
        calls.lastPreviewTitle = siteTitleEnv;
        assert.ok(!env.some(v => v.key.startsWith("WAKA_FILES_")));
        assert.ok(env.some(v => v.key === "WAKA_SITE_PREVIEW" && v.value === "1"));
        assert.ok(!env.some(v => v.key.startsWith("WAKA_SSO_")));
        assert.ok(!env.some(v => v.key === "WAKA_EVENT_URL" || v.key === "WAKA_EVENT_SECRET"));
      } else {
        calls.lastDeployTitle = siteTitleEnv;
        assert.ok(env.some(v => v.key === "WAKA_SSO_SECRET" && v.value.length === 64));
        assert.ok(env.some(v => v.key === "WAKA_SSO_URL" && v.value.endsWith("/api/sites/" + name.slice("waka-site-".length) + "/open")));
        assert.ok(env.some(v => v.key === "WAKA_FILES_URL" && v.value.endsWith("/files")));
        assert.ok(env.some(v => v.key === "WAKA_FILES_SECRET" && v.value !== env.find(e => e.key === "WAKA_DATA_SECRET")?.value));
        assert.ok(env.some(v => v.key === "WAKA_EVENT_URL" && v.value.endsWith("/site_" + name.slice("waka-site-".length))));
        assert.ok(env.some(v => v.key === "WAKA_EVENT_SECRET" && v.value.length > 32));
      }
      assert.ok(env.some(v => v.key === "DATABASE_URL" && new URL(v.value).username.startsWith("site_app")));
    }
    if (pathname.endsWith("/aliases") && init?.method === "POST") {
      const alias = (JSON.parse(String(init?.body)) as { alias: string }).alias;
      calls.previewAlias = alias;
      return Response.json({ alias });
    }
    if (pathname.includes("/rollback/") && init?.method === "POST") {
      const target = decodeURIComponent(pathname.split("/rollback/").pop()!);
      calls.rollbacks.push(target);
      calls.liveDeployment = target;
      return Response.json({});
    }
    if (pathname.includes("/promote/") && init?.method === "POST") {
      const target = decodeURIComponent(pathname.split("/promote/").pop()!);
      calls.liveDeployment = target;
      return Response.json({});
    }
    if (pathname.endsWith("/deployments")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { target?: string };
      if (body.target === "production") {
        calls.builds++;
        const id = "build-" + calls.builds;
        if (!calls.fail) calls.liveDeployment = id;
        return Response.json({ id, name, projectId: "project", readyState: calls.fail ? "ERROR" : "READY" });
      }
      calls.previewBuilds++;
      return Response.json({ id: "preview-build", name, projectId: "project", readyState: calls.previewFail ? "ERROR" : "READY" });
    }
    if (pathname.endsWith("/events")) return Response.json([{ payload: { text: "compile failure" } }]);
    return Response.json(project);
  };
  t.after(() => { globalThis.fetch = fallback; });
  const page = { path: "app/page.tsx", bytes: Buffer.from("export default async function Page(){ await requireMember(); return null; }") };
  const publish = (files = [page]) => publishSite({ actor, blobs, title: "Test Site", files });
  async function member(email: string, preview = false) {
    const client = new TestClient({ connectionString: siteDatabase(preview ? previewUri : uri).connection });
    await client.connect();
    try { return (await client.query("SELECT role, account FROM waka_private.lookup_member($1)", [email])).rows[0]; }
    finally { await client.end(); }
  }
  return { actor, blobs, page, publish, member, calls, uri, previewUri };
}
