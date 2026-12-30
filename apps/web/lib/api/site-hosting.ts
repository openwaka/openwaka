import { billingEnabled, isPaidOrganization, legacySiteUrl, siteName, sitePreviewName, sitePreviewUrl, siteUrl, type DocAsset } from "@waka/db";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { appBaseURL } from "../auth/origin";
import { emailSenderFromEnv, hasResendKey } from "../email";

export class SiteError extends Error {}

const authConfig = z.object({ auth_provider: z.literal("better_auth"), base_url: z.url({ protocol: /^https$/ }) });
const aliasConfig = z.object({
  name: z.string(), projectId: z.string(), verified: z.boolean(),
  redirect: z.string().nullish(), gitBranch: z.string().nullish(), customEnvironmentId: z.string().nullish(),
});

export async function siteAuthKeys(baseUrl: string, request = fetch) {
  const response = await request(baseUrl.replace(/\/$/, "") + "/.well-known/jwks.json", {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new SiteError("Site sign-in keys unavailable.");
  return z.object({ keys: z.array(z.object({
    kid: z.string(), kty: z.string(), crv: z.string().optional(), x: z.string().optional(),
  })) }).parse(await response.json()).keys;
}

type Env = Record<string, string | undefined>;
/** Provider access. Existing Sites need it for access changes and removal even after a team is no longer enabled. */
export function siteSettings(env: Env = process.env) {
  const token = env.WAKA_SITES_VERCEL_TOKEN?.trim(), team = env.WAKA_SITES_VERCEL_TEAM_ID?.trim();
  const key = env.WAKA_SITES_NEON_API_KEY?.trim(), org = env.WAKA_SITES_NEON_ORG_ID?.trim();
  return token && team && key && org ? { token, team, key, org } : null;
}

function siteOrgTokens(env: Env = process.env) {
  return (env.WAKA_SITES_ORGS ?? "").split(",").map(id => id.trim()).filter(Boolean);
}

/** Synchronous fast-path check for static allowlists (`*` or explicit team IDs). */
export function sitesEnabled(organizationId: string, env: Env = process.env) {
  if (!siteSettings(env)) return false;
  const teams = siteOrgTokens(env);
  return teams.includes("*") || teams.includes(organizationId);
}

/** Whether a team can create and update Sites, including `WAKA_SITES_ORGS=paid` for teams on a paid plan. */
export async function sitesEnabledForOrg(
  organizationId: string,
  env: Env = process.env,
  checkPaid: (orgId: string) => Promise<boolean> = isPaidOrganization,
) {
  if (!siteSettings(env)) return false;
  const teams = siteOrgTokens(env);
  if (teams.includes("*") || teams.includes(organizationId)) return true;
  if (teams.includes("paid")) return !billingEnabled(env) || await checkPaid(organizationId);
  return false;
}

/** Optional per-team limit on active Sites with sign-in (`WAKA_SITES_MAX_PER_ORG`). Unset or non-positive means unlimited. */
export function sitesMaxPerOrg(env: Env = process.env): number | null {
  const raw = env.WAKA_SITES_MAX_PER_ORG?.trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const limit = Number(raw);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : null;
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

export function siteHosting(settings: NonNullable<ReturnType<typeof siteSettings>>, request = fetch, configEnv: Env = process.env) {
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
    if (response.status === 423 && neon) return { _locked: true } as unknown;
    // The deployment went live between the check and the request.
    if (response.status === 409 && path.includes("/promote/")) return null;
    if (response.status === 409 && path.endsWith("/domains") && !neon) return null;
    if (response.status === 409 && path.endsWith("/aliases") && !neon)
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
  const branchSchema = z.object({ id: z.string().regex(/^[\w-]+$/), name: z.string().optional(), default: z.boolean() });
  async function listBranches(docId: string) {
    const resource = await find(docId);
    if (!resource) throw new SiteError("Site database unavailable.");
    const path = "/projects/" + resource.id;
    const branches = z.object({ branches: z.array(branchSchema) })
      .parse(await api("neon", path + "/branches")).branches;
    return { path, branches };
  }
  async function branchPath(docId: string) {
    const { path, branches } = await listBranches(docId);
    const branch = branches.find(b => b.default);
    if (!branch) throw new SiteError("Site database is starting. Retry publication.");
    return { path, branch: branch.id };
  }
  async function neonApi(path: string, method = "GET", body?: unknown, missingOK = false) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const result = await api("neon", path, method, body, missingOK);
      if (result && typeof result === "object" && "_locked" in result) {
        if (attempt === 5) throw new SiteError("Site database is busy. Retry the operation.");
        await wait(2000);
        continue;
      }
      return result;
    }
    throw new SiteError("Site database is busy. Retry the operation.");
  }
  async function configureAuth(path: string, branch: string, domain: string) {
    const auth = `${path}/branches/${branch}/auth`;
    const config = await neonApi(auth, "GET", undefined, true)
      ?? await neonApi(auth, "POST", { auth_provider: "better_auth" });
    const { base_url } = authConfig.parse(config);
    const { domains } = z.object({ domains: z.array(z.object({ domain: z.string() })) }).parse(await neonApi(auth + "/domains"));
    if (!domains.some(d => d.domain === domain)) await neonApi(auth + "/domains", "POST", { domain, auth_provider: "better_auth" });
    // Neon sends email codes only while email sign-in is enabled. Without sign-up, nobody can set a password for an invited address first.
    await neonApi(auth + "/email_and_password", "PATCH", { enabled: true, disable_sign_up: true, email_verification_method: "otp", require_email_verification: true });
    await neonApi(auth + "/plugins/magic-link", "PATCH", { enabled: false });
    await neonApi(auth + "/plugins/phone-number", "PATCH", { enabled: false });
    const { providers } = z.object({ providers: z.array(z.object({ id: z.string() })) }).parse(await neonApi(auth + "/oauth_providers"));
    for (const provider of providers) await neonApi(auth + "/oauth_providers/" + encodeURIComponent(provider.id), "DELETE");
    return base_url;
  }
  async function connectionFor(path: string, branch: string) {
    return z.object({ uri: z.string().min(1) }).parse(await neonApi(
      `${path}/connection_uri?branch_id=${branch}&database_name=neondb&role_name=neondb_owner&pooled=false`)).uri;
  }
  const neon = {
    find,
    async create(docId: string) {
      const name = siteName(docId);
      if (!await find(docId)) {
        const { count } = z.object({ count: z.number() }).parse(await neonApi("/projects/count?org_id=" + org));
        if (count >= 80) console.warn("Site database capacity", { count });
        if (count >= 90) throw new SiteError("Site database capacity reached.");
        const created = await neonApi("/projects", "POST", { project: { name, org_id: settings.org, region_id: "aws-us-east-1" } });
        exact(docId, z.object({ project }).parse(created).project);
      }
      const { path, branch } = await branchPath(docId);
      return configureAuth(path, branch, legacySiteUrl(docId));
    },
    async signIn(docId: string) {
      const { path, branch } = await branchPath(docId);
      const { base_url } = authConfig.parse(await neonApi(`${path}/branches/${branch}/auth`));
      return { baseUrl: base_url, connection: () => connectionFor(path, branch) };
    },
    async connection(docId: string) {
      const { path, branch } = await branchPath(docId);
      return connectionFor(path, branch);
    },
    async createPreview(docId: string) {
      const { path, branches } = await listBranches(docId);
      const production = branches.find(b => b.default);
      if (!production) throw new SiteError("Site database is starting. Retry preview.");
      for (const stale of branches.filter(b => !b.default && b.name === "preview")) {
        await neonApi(`${path}/branches/${stale.id}`, "DELETE");
      }
      const created = z.object({ branch: branchSchema }).parse(await neonApi(`${path}/branches`, "POST", {
        branch: { name: "preview", parent_id: production.id },
        endpoints: [{ type: "read_write" }],
      })).branch;
      const auth = await configureAuth(path, created.id, sitePreviewUrl(docId));
      // A fork must never deliver its codes to the live Site's receiver.
      if (hasResendKey(configEnv)) await configureMail(path, created.id, docId, false);
      const uri = await connectionFor(path, created.id);
      return { auth, uri };
    },
    async previewConnection(docId: string) {
      if (!await find(docId)) return null;
      const { path, branches } = await listBranches(docId);
      const preview = branches.find(b => !b.default && b.name === "preview");
      return preview ? connectionFor(path, preview.id) : null;
    },
    async removePreview(docId: string) {
      if (!await find(docId)) return;
      const { path, branches } = await listBranches(docId);
      for (const preview of branches.filter(b => !b.default && b.name === "preview")) {
        await neonApi(`${path}/branches/${preview.id}`, "DELETE");
      }
    },
    async addDomain(docId: string, domain: string) {
      const { path, branch } = await branchPath(docId);
      const auth = `${path}/branches/${branch}/auth`;
      const { domains } = z.object({ domains: z.array(z.object({ domain: z.string() })) }).parse(await neonApi(auth + "/domains"));
      if (!domains.some(d => d.domain === domain)) await neonApi(auth + "/domains", "POST", { domain, auth_provider: "better_auth" });
    },
    async removeDomain(docId: string, domain: string) {
      if (!await find(docId)) return;
      const { path, branch } = await branchPath(docId);
      const auth = `${path}/branches/${branch}/auth`;
      const { domains } = z.object({ domains: z.array(z.object({ domain: z.string() })) }).parse(await neonApi(auth + "/domains"));
      if (!domains.some(d => d.domain === domain)) return;
      await neonApi(auth + "/domains", "DELETE", { auth_provider: "better_auth", domains: [{ domain }] }, true);
    },
    async setAuthAppName(docId: string, name: string, target: "production" | "preview" = "production") {
      const appName = name.trim().slice(0, 256);
      if (!appName) return;
      if (target === "preview") {
        const { path, branches } = await listBranches(docId);
        const preview = branches.find(b => !b.default && b.name === "preview");
        if (!preview) return;
        await neonApi(`${path}/branches/${preview.id}/auth/config`, "PATCH", { name: appName });
        return;
      }
      const { path, branch } = await branchPath(docId);
      await neonApi(`${path}/branches/${branch}/auth/config`, "PATCH", { name: appName });
    },
    async remove(docId: string) {
      const resource = await find(docId);
      if (resource) await neonApi("/projects/" + resource.id, "DELETE");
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
  async function ensureAlias(id: string, origin: string) {
    const hostname = new URL(origin).hostname;
    const path = `/v9/projects/${id}/domains/${hostname}`;
    const read = () => api("vercel", path, "GET", undefined, true);
    // A concurrent add can also return 409. Only accept a confirmed production alias of this project.
    const domain = await read() ?? await api("vercel", `/v10/projects/${id}/domains`, "POST", { name: hostname }) ?? await read();
    if (!domain) throw new SiteError("The Site address belongs to another project. Deployment stopped.");
    function check(value: unknown) {
      const alias = aliasConfig.parse(value);
      if (alias.name !== hostname || alias.projectId !== id || alias.redirect || alias.gitBranch || alias.customEnvironmentId)
        throw new SiteError("Unable to verify the Site address for this project.");
      return alias.verified;
    }
    if (!check(domain)) {
      const verified = await api("vercel", path + "/verify", "POST").catch(() => null);
      if (!verified || !check(verified)) throw new SiteError(`Verify ${hostname} in the Sites Vercel team and check wildcard DNS before retrying.`);
    }
  }

  async function configureMail(path: string, branch: string, docId: string, enabled: boolean) {
    const origin = appBaseURL(configEnv);
    if (!origin?.startsWith("https://")) throw new SiteError("Site email requires a public HTTPS app URL.");
    const webhook_url = new URL(`/api/sites/${docId}/otp`, origin).href;
    const auth = `${path}/branches/${branch}/auth`;
    const current = z.object({
      enabled: z.boolean(), webhook_url: z.string().nullish(), enabled_events: z.array(z.string()).nullish(),
    }).parse(await neonApi(auth + "/webhooks", "GET", undefined, true) ?? { enabled: false });
    if (current.enabled) {
      if (current.webhook_url !== webhook_url || current.enabled_events?.join() !== "send.otp")
        throw new SiteError("This Site has a different Auth webhook. Check its configuration before retrying.");
      if (enabled) return;
    } else if (!enabled) return;
    if (enabled) {
      // Initialize the branch's signing key before Neon sends the first code.
      const { base_url } = authConfig.parse(await neonApi(auth));
      await siteAuthKeys(base_url, request);
    }
    await neonApi(auth + "/webhooks", "PUT", enabled
      ? { enabled: true, webhook_url, enabled_events: ["send.otp"], timeout_seconds: 10 }
      : { enabled: false });
  }

  async function mail(docId: string, enabled: boolean) {
    if (enabled && !await emailSenderFromEnv(configEnv, request)) throw new SiteError("Verify the Site email sending domain before retrying.");
    const { path, branch } = await branchPath(docId);
    await configureMail(path, branch, docId, enabled);
  }

  function origins(docId: string) {
    return [...new Set([legacySiteUrl(docId), siteUrl(docId, configEnv.WAKA_SITES_DOMAIN ?? "")])];
  }

  async function healthy(urls: string[], deadline: number) {
    const checks = await Promise.all(urls.map(url => request(url + "/sign-in", {
      redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    }).catch(() => null)));
    return checks.every(response => response?.status === 200);
  }

  async function backfill(docId: string) {
    const existing = await lookup(docId);
    if (!existing?.targets?.production) throw new SiteError("Site has no production deployment.");
    const urls = origins(docId);
    const id = checked(docId, existing).id;
    for (const url of urls) await ensureAlias(id, url);
    for (const url of urls) await neon.addDomain(docId, url);
    if (!await healthy(urls, Date.now() + 15_000)) throw new SiteError("Check DNS and TLS for both Site addresses and retry.");
    if (hasResendKey(configEnv)) await mail(docId, true);
  }

  async function deploy(docId: string, files: DocAsset[], env: Record<string, string>) {
    const name = siteName(docId);
    const config = { framework: "nextjs", serverlessFunctionRegion: "iad1", oidcTokenConfig: { enabled: false }, ssoProtection: null };
    const existing = await lookup(docId);
    const resource = checked(docId, existing
      ? await api("vercel", "/v9/projects/" + existing.id, "PATCH", config)
      : await api("vercel", "/v11/projects", "POST", { name, ...config }));
    const id = resource.id;
    const urls = origins(docId);
    for (const url of urls) await ensureAlias(id, url);
    // Provisioning already trusts the legacy URL. Confirm ownership before trusting the new hostname.
    if (urls[1]) await neon.addDomain(docId, urls[1]);
    if (hasResendKey(configEnv)) await mail(docId, true);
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
          if (await healthy(urls, deadline)) {
            return { projectId: id, deploymentId: build, previousDeploymentId: existing?.targets?.production?.id ?? null };
          }
          await wait(1000);
        } while (Date.now() < deadline);
        const previous = existing?.targets?.production?.id;
        if (previous && previous !== build && await live() === build)
          await api("vercel", `/v1/projects/${id}/rollback/${encodeURIComponent(previous)}`, "POST");
        throw new SiteError("The new Site version did not go live or its sign-in check failed.");
      }
      if (state.readyState === "ERROR" || state.readyState === "CANCELED") throw await buildError(build, env);
      await wait(2000);
      state = exact(docId, deployment.parse(await api("vercel", "/v13/deployments/" + build)));
    }
    throw new SiteError("Site deployment timed out. Check its status before retrying.");
  }
  async function rollback(docId: string, deployed: { projectId: string; deploymentId: string; previousDeploymentId: string | null }) {
    const { projectId: id, deploymentId: build, previousDeploymentId: previous } = deployed;
    if (!previous || previous === build) return;
    const current = await lookup(docId);
    if (!current || current.id !== id || current.targets?.production?.id !== build) return;
    await api("vercel", `/v1/projects/${id}/rollback/${encodeURIComponent(previous)}`, "POST");
  }
  async function projectId(docId: string) {
    return (await lookup(docId))?.id ?? null;
  }
  async function buildError(build: string, env: Record<string, string>) {
    const events = await api("vercel", `/v3/deployments/${build}/events?direction=backward&limit=150&follow=0`);
    const lines = z.array(z.object({ payload: z.object({ text: z.string().optional() }).optional() })).parse(events)
      .flatMap(event => event.payload?.text?.split("\n") ?? []).filter(line => line.trim()).slice(0, 60).reverse();
    let message = lines.join("\n").slice(-12000);
    const password = env.DATABASE_URL && new URL(env.DATABASE_URL).password;
    for (const value of [...Object.entries(env).map(([key, value]) => key === "WAKA_SITE_TITLE" || key === "WAKA_SITE_PREVIEW" ? "" : value), password]) if (value) message = message.replaceAll(value, "[redacted]");
    return new SiteError("Site build failed. Fix the source and publish again.\n" + message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]"));
  }
  async function deployPreview(docId: string, files: DocAsset[], env: Record<string, string>) {
    const name = siteName(docId);
    const existing = await lookup(docId);
    if (!existing) throw new SiteError("Site project unavailable. Publish the Site first.");
    const resource = checked(docId, existing);
    const id = resource.id;
    await api("vercel", `/v10/projects/${id}/env?upsert=true`, "POST",
      Object.entries(env).map(([key, value]) => ({ key, value, type: "sensitive", target: ["preview"] })));
    if (checked(docId, await lookup(docId)).id !== id) throw new SiteError("Site project changed.");
    const created = await api("vercel", "/v13/deployments", "POST", {
      name, project: id,
      files: files.map(({ path, bytes }) => ({ file: path, data: Buffer.from(bytes).toString("base64"), encoding: "base64" })),
    });
    let state = exact(docId, deployment.parse(created));
    const build = state.id;
    const hostname = `${sitePreviewName(docId)}.vercel.app`;
    const url = sitePreviewUrl(docId);
    for (let i = 0; i < 150; i++) {
      if (state.projectId !== id || state.id !== build) throw new SiteError("Unexpected Site deployment.");
      if (state.readyState === "READY") {
        const assigned = z.object({ alias: z.string() }).parse(await api("vercel", `/v2/deployments/${build}/aliases`, "POST", { alias: hostname }));
        if (assigned.alias !== hostname) throw new SiteError("Unable to verify the Site preview address.");
        const deadline = Date.now() + 40_000;
        do {
          const response = await request(url + "/sign-in", {
            redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
          }).catch(() => null);
          if (response?.status === 200) return { deploymentId: build, url };
          await wait(1000);
        } while (Date.now() < deadline);
        throw new SiteError("The Site preview did not go live or its sign-in check failed.");
      }
      if (state.readyState === "ERROR" || state.readyState === "CANCELED") throw await buildError(build, env);
      await wait(2000);
      state = exact(docId, deployment.parse(await api("vercel", "/v13/deployments/" + build)));
    }
    throw new SiteError("Site preview deployment timed out. Check its status before retrying.");
  }
  async function removePreview(docId: string, deploymentId?: string) {
    const hostname = `${sitePreviewName(docId)}.vercel.app`;
    await api("vercel", "/v2/aliases/" + encodeURIComponent(hostname), "DELETE", undefined, true);
    if (deploymentId && /^[\w-]+$/.test(deploymentId)) {
      await api("vercel", "/v13/deployments/" + encodeURIComponent(deploymentId), "DELETE", undefined, true);
    }
    await neon.removePreview(docId);
  }
  async function remove(docId: string) {
    const resource = await lookup(docId);
    if (resource) await api("vercel", "/v9/projects/" + resource.id, "DELETE");
    await neon.remove(docId);
  }
  return { neon, projectId, backfill, mail, deploy, rollback, deployPreview, removePreview, remove };
}
