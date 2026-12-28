import { siteName, siteUrl, type DocAsset } from "@waka/db";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";

export class SiteError extends Error {}

type Env = Record<string, string | undefined>;
/** Provider access. Existing Sites need it for access changes and removal even after a team is no longer enabled. */
export function siteSettings(env: Env = process.env) {
  const token = env.WAKA_SITES_VERCEL_TOKEN?.trim(), team = env.WAKA_SITES_VERCEL_TEAM_ID?.trim();
  const key = env.WAKA_SITES_NEON_API_KEY?.trim(), org = env.WAKA_SITES_NEON_ORG_ID?.trim();
  return token && team && key && org ? { token, team, key, org } : null;
}

/** Whether a team can create and update Sites. */
export function sitesEnabled(organizationId: string, env: Env = process.env) {
  const teams = env.WAKA_SITES_ORGS?.split(",").map(id => id.trim());
  return !!siteSettings(env) && !!(teams?.includes("*") || teams?.includes(organizationId));
}

const project = z.object({ id: z.string().regex(/^[\w-]+$/), name: z.string() });
const vercelProject = project.extend({
  oidcTokenConfig: z.object({ enabled: z.boolean().optional() }).nullish(),
  ssoProtection: z.object({ deploymentType: z.string() }).nullish(),
  targets: z.object({ production: z.object({ id: z.string() }).nullish() }).optional(),
  lastAliasRequest: z.object({ toDeploymentId: z.string(), jobStatus: z.string() }).nullish(),
});
const deployment = z.object({ id: z.string().regex(/^[\w-]+$/), projectId: z.string(), name: z.string(), readyState: z.string().optional() });

function exact<T extends { name: string }>(docId: string, resource: T) {
  if (resource.name !== siteName(docId)) throw new SiteError("Unexpected Site resource. Check the hosting configuration.");
  return resource;
}

export function siteHosting(settings: NonNullable<ReturnType<typeof siteSettings>>, request = fetch) {
  async function api(service: "neon" | "vercel", path: string, method = "GET", body?: unknown, missingOK = false) {
    const neon = service === "neon";
    const url = new URL((neon ? "https://console.neon.tech/api/v2" : "https://api.vercel.com") + path);
    if (!neon) url.searchParams.set("teamId", settings.team);
    const response = await request(url, {
      method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${neon ? settings.key : settings.token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 404 && (missingOK || method === "DELETE")) return null;
    // The deployment went live between the check and the request.
    if (response.status === 409 && path.includes("/promote/")) return null;
    if (response.status === 409 && path.endsWith("/domains") && !neon)
      throw new SiteError("The Site address belongs to another project. Deployment stopped.");
    if (!response.ok) throw new SiteError(`Site hosting (${service}) returned ${response.status}. Retry the operation.`);
    const text = await response.text();
    return text ? JSON.parse(text) as unknown : null;
  }
  const org = encodeURIComponent(settings.org);
  async function find(docId: string) {
    const name = siteName(docId);
    let cursor: string | undefined;
    do {
      const result = z.object({ projects: project.array(), pagination: z.object({ cursor: z.string() }).optional() })
        .parse(await api("neon", `/projects?org_id=${org}&search=${name}&limit=100${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`));
      const match = result.projects.find(p => p.name === name);
      if (match) {
        const found = await api("neon", "/projects/" + match.id, "GET", undefined, true);
        if (!found) return null;
        const current = z.object({ project: project.extend({ org_id: z.string() }) }).parse(found).project;
        if (current.id !== match.id || current.org_id !== settings.org) throw new SiteError("Unexpected Site project.");
        return exact(docId, current);
      }
      cursor = result.pagination?.cursor;
    } while (cursor);
    return null;
  }
  async function branchPath(docId: string) {
    const resource = await find(docId);
    if (!resource) throw new SiteError("Site database unavailable.");
    const path = "/projects/" + resource.id;
    const branches = z.object({ branches: z.array(z.object({ id: z.string().regex(/^[\w-]+$/), default: z.boolean() })) })
      .parse(await api("neon", path + "/branches")).branches;
    const branch = branches.find(b => b.default);
    if (!branch) throw new SiteError("Site database is starting. Retry publication.");
    return { path, branch: branch.id };
  }
  const neon = {
    find,
    async create(docId: string) {
      const name = siteName(docId);
      if (!await find(docId)) {
        const { count } = z.object({ count: z.number() }).parse(await api("neon", "/projects/count?org_id=" + org));
        if (count >= 80) console.warn("Site database capacity", { count });
        if (count >= 90) throw new SiteError("Site database capacity reached.");
        const created = await api("neon", "/projects", "POST", { project: { name, org_id: settings.org, region_id: "aws-us-east-1" } });
        exact(docId, z.object({ project }).parse(created).project);
      }
      const { path, branch } = await branchPath(docId);
      const auth = `${path}/branches/${branch}/auth`;
      const config = await api("neon", auth, "GET", undefined, true)
        ?? await api("neon", auth, "POST", { auth_provider: "better_auth" });
      const { base_url } = z.object({ auth_provider: z.literal("better_auth"), base_url: z.url() }).parse(config);
      const domain = siteUrl(docId);
      const { domains } = z.object({ domains: z.array(z.object({ domain: z.string() })) }).parse(await api("neon", auth + "/domains"));
      if (!domains.some(d => d.domain === domain)) await api("neon", auth + "/domains", "POST", { domain, auth_provider: "better_auth" });
      await api("neon", auth + "/email_and_password", "PATCH", { enabled: false, email_verification_method: "otp", require_email_verification: true });
      await api("neon", auth + "/plugins/magic-link", "PATCH", { enabled: false });
      await api("neon", auth + "/plugins/phone-number", "PATCH", { enabled: false });
      const { providers } = z.object({ providers: z.array(z.object({ id: z.string() })) }).parse(await api("neon", auth + "/oauth_providers"));
      for (const provider of providers) await api("neon", auth + "/oauth_providers/" + encodeURIComponent(provider.id), "DELETE");
      return base_url;
    },
    async connection(docId: string) {
      const { path, branch } = await branchPath(docId);
      return z.object({ uri: z.string().min(1) }).parse(await api("neon",
        `${path}/connection_uri?branch_id=${branch}&database_name=neondb&role_name=neondb_owner&pooled=false`)).uri;
    },
    async addDomain(docId: string, domain: string) {
      const { path, branch } = await branchPath(docId);
      const auth = `${path}/branches/${branch}/auth`;
      const { domains } = z.object({ domains: z.array(z.object({ domain: z.string() })) }).parse(await api("neon", auth + "/domains"));
      if (!domains.some(d => d.domain === domain)) await api("neon", auth + "/domains", "POST", { domain, auth_provider: "better_auth" });
    },
    async removeDomain(docId: string, domain: string) {
      if (!await find(docId)) return;
      const { path, branch } = await branchPath(docId);
      const auth = `${path}/branches/${branch}/auth`;
      const { domains } = z.object({ domains: z.array(z.object({ domain: z.string() })) }).parse(await api("neon", auth + "/domains"));
      if (!domains.some(d => d.domain === domain)) return;
      await api("neon", auth + "/domains", "DELETE", { auth_provider: "better_auth", domains: [{ domain }] }, true);
    },
    async remove(docId: string) {
      const resource = await find(docId);
      if (resource) await api("neon", "/projects/" + resource.id, "DELETE");
    },
  };

  async function lookup(docId: string) {
    const result = await api("vercel", `/v9/projects/${siteName(docId)}?rollbackInfo=true`, "GET", undefined, true);
    return result === null ? null : exact(docId, vercelProject.parse(result));
  }
  function checked(docId: string, value: unknown) {
    const resource = exact(docId, vercelProject.parse(value));
    if (resource.oidcTokenConfig?.enabled !== false) throw new SiteError("Site deployment refused. OIDC must be off.");
    if (resource.ssoProtection !== null && resource.ssoProtection?.deploymentType !== "preview")
      throw new SiteError("Site deployment refused. Production requires Vercel login or protection is unknown.");
    return resource;
  }
  async function deploy(docId: string, files: DocAsset[], env: Record<string, string>) {
    const name = siteName(docId);
    const config = { framework: "nextjs", serverlessFunctionRegion: "iad1", oidcTokenConfig: { enabled: false }, ssoProtection: null };
    const existing = await lookup(docId);
    const resource = checked(docId, existing
      ? await api("vercel", "/v9/projects/" + existing.id, "PATCH", config)
      : await api("vercel", "/v11/projects", "POST", { name, ...config }));
    const id = resource.id;
    // Vercel shortens generated aliases. Register the complete derived hostname explicitly.
    const hostname = new URL(siteUrl(docId)).hostname;
    const domain = await api("vercel", `/v9/projects/${id}/domains/${hostname}`, "GET", undefined, true)
      ?? await api("vercel", `/v10/projects/${id}/domains`, "POST", { name: hostname });
    const alias = z.object({ name: z.string(), projectId: z.string(), verified: z.boolean() }).parse(domain);
    if (alias.name !== hostname || alias.projectId !== id || !alias.verified)
      throw new SiteError("Unable to verify the Site address for this project.");
    await api("vercel", `/v10/projects/${id}/env?upsert=true`, "POST",
      Object.entries(env).map(([key, value]) => ({ key, value, type: "sensitive", target: ["production"] })));
    if (checked(docId, await lookup(docId)).id !== id) throw new SiteError("Site project changed.");
    const created = await api("vercel", "/v13/deployments", "POST", {
      name, project: id, target: "production",
      files: files.map(({ path, bytes }) => ({ file: path, data: Buffer.from(bytes).toString("base64"), encoding: "base64" })),
    });
    let state = exact(docId, deployment.parse(created));
    const build = state.id;
    for (let i = 0; i < 150; i++) {
      if (state.projectId !== id || state.id !== build) throw new SiteError("Unexpected Site deployment.");
      if (state.readyState === "READY") {
        // Vercel names the new target while the promotion is still pending, so its job must have succeeded too.
        const live = async () => {
          const current = await lookup(docId);
          const target = current?.targets?.production?.id, last = current?.lastAliasRequest;
          return last && last.toDeploymentId === target && last.jobStatus !== "succeeded" ? undefined : target;
        };
        const deadline = Date.now() + 40_000;
        let promoted = false;
        do {
          // After a rollback Vercel keeps the address on the old deployment until another one is promoted.
          if (await live() !== build) {
            if (!promoted) await api("vercel", `/v10/projects/${id}/promote/${build}`, "POST");
            promoted = true;
            await wait(1000);
            continue;
          }
          const response = await request(siteUrl(docId) + "/sign-in", {
            redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
          }).catch(() => null);
          if (response?.status === 200) return;
          await wait(1000);
        } while (Date.now() < deadline);
        const previous = existing?.targets?.production?.id;
        if (previous && previous !== build && await live() === build)
          await api("vercel", `/v1/projects/${id}/rollback/${encodeURIComponent(previous)}`, "POST");
        throw new SiteError("The new Site version did not go live or its sign-in check failed.");
      }
      if (state.readyState === "ERROR" || state.readyState === "CANCELED") {
        const events = await api("vercel", `/v3/deployments/${build}/events?direction=backward&limit=150&follow=0`);
        const lines = z.array(z.object({ payload: z.object({ text: z.string().optional() }).optional() })).parse(events)
          .flatMap(event => event.payload?.text?.split("\n") ?? []).filter(line => line.trim()).slice(0, 60).reverse();
        let message = lines.join("\n").slice(-12000);
        const password = env.DATABASE_URL && new URL(env.DATABASE_URL).password;
        for (const value of [...Object.entries(env).map(([key, value]) => key === "WAKA_SITE_TITLE" ? "" : value), password]) if (value) message = message.replaceAll(value, "[redacted]");
        throw new SiteError("Site build failed. Fix the source and publish again.\n" + message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]"));
      }
      await wait(2000);
      state = exact(docId, deployment.parse(await api("vercel", "/v13/deployments/" + build)));
    }
    throw new SiteError("Site deployment timed out. Check its status before retrying.");
  }
  async function projectId(docId: string) {
    return (await lookup(docId))?.id ?? null;
  }
  async function remove(docId: string) {
    const resource = await lookup(docId);
    if (resource) await api("vercel", "/v9/projects/" + resource.id, "DELETE");
    await neon.remove(docId);
  }
  return { neon, projectId, deploy, remove };
}
