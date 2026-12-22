import { createHmac } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { databaseSecret } from "@waka/db";
import { z } from "zod";
import type { DocDomain, DomainRecord } from "../doc-domain";

const projectDomain = z.object({
  name: z.string(), apexName: z.string(), projectId: z.string(), verified: z.boolean(),
  redirect: z.string().nullish(), gitBranch: z.string().nullish(), customEnvironmentId: z.string().nullish(),
  verification: z.array(z.object({ type: z.string(), domain: z.string(), value: z.string() })).optional(),
});
const configuration = z.object({
  misconfigured: z.boolean(),
  configuredBy: z.string().nullable(),
  recommendedCNAME: z.array(z.object({ rank: z.number(), value: z.string().min(1) })),
  recommendedIPv4: z.array(z.object({ rank: z.number(), value: z.array(z.string().min(1)) })),
});
const certificates = z.object({
  certs: z.array(z.object({ cns: z.array(z.string()), expiresAt: z.number() })),
  // The documented example is a string, the documented type a number.
  pagination: z.object({ next: z.union([z.number(), z.string()]).nullish() }),
});

function routingRecords(domain: z.infer<typeof projectDomain>, config: z.infer<typeof configuration>): DomainRecord[] {
  const name = domain.name;
  const cname = config.recommendedCNAME.find(entry => entry.rank === 1);
  if (domain.apexName !== name && cname) return [{ name, type: "CNAME", value: cname.value }];
  const ips = config.recommendedIPv4.find(entry => entry.rank === 1)?.value;
  if (!ips?.length) throw new Error("Missing DNS recommendation");
  return ips.map(value => ({ name, type: "A", value }));
}

export function docDomainSettings(env = process.env) {
  const token = env.WAKA_DOCS_VERCEL_TOKEN?.trim();
  const projectId = env.WAKA_DOCS_VERCEL_PROJECT_ID?.trim();
  const teamId = env.WAKA_DOCS_VERCEL_TEAM_ID?.trim();
  const secret = env.BETTER_AUTH_SECRET?.trim() || databaseSecret("doc-domain", env);
  return token && projectId && teamId && secret ? { token, projectId, teamId, secret } : null;
}

export function vercelDomains(
  settings: NonNullable<ReturnType<typeof docDomainSettings>>,
  request = fetch,
  lookup = resolveTxt,
) {
  const { token, projectId, teamId, secret } = settings;
  const project = `projects/${encodeURIComponent(projectId)}/domains`;
  const domainPath = (name: string) => `/v9/${project}/${encodeURIComponent(name)}`;

  async function api(path: string, method = "GET", params: Record<string, string> = {}, body?: string) {
    const url = new URL(path, "https://api.vercel.com");
    url.search = new URLSearchParams({ teamId, ...params }).toString();
    return request(url, {
      method, body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    });
  }

  async function json(response: Response) {
    if (!response.ok) throw new Error(`Domain provider returned ${response.status}`);
    return response.json();
  }

  async function hasCertificate(hostname: string) {
    const wildcard = "*." + hostname.slice(hostname.indexOf(".") + 1);
    let until: number | null = null;
    do {
      const page = certificates.parse(await json(await api("/v8/certs", "GET", until ? { until: String(until) } : {})));
      if (page.certs.some(cert => cert.expiresAt > Date.now() &&
        cert.cns.some(cn => cn.toLowerCase() === hostname || cn.toLowerCase() === wildcard))) return true;
      const next: number | null = page.pagination.next == null ? null : Number(page.pagination.next);
      if (until !== null && next !== null && !(next < until)) break;
      until = next;
    } while (until !== null);
    return false;
  }

  return {
    async exists(hostname: string) {
      const response = await api(domainPath(hostname));
      if (response.status === 404) return false;
      await json(response);
      return true;
    },

    async add(hostname: string) {
      const response = await api(`/v10/${project}`, "POST", {}, JSON.stringify({ name: hostname }));
      // Never adopt (or later delete) a deployment alias that already belonged to this project.
      if (response.status === 409) return false;
      await json(response);
      return true;
    },

    async remove(hostname: string) {
      const response = await api(domainPath(hostname), "DELETE");
      if (!response.ok && response.status !== 404) throw new Error("Domain removal failed");
    },

    async inspect(hostname: string, organizationId: string, verify: boolean): Promise<DocDomain> {
      const path = domainPath(hostname);
      const domain = projectDomain.parse(await json(await api(path)));
      if (domain.name !== hostname || domain.projectId !== projectId || domain.redirect || domain.gitBranch || domain.customEnvironmentId) {
        throw new Error("Unexpected project domain");
      }
      // Vercel verifies the hosting project. The TXT proof binds a claim to one Waka team.
      const proof: DomainRecord = {
        type: "TXT", name: `_waka.${hostname}`,
        value: createHmac("sha256", secret).update(JSON.stringify(["waka-doc-domain-v1", organizationId, hostname])).digest("hex"),
      };
      const [config, answers] = await Promise.all([
        api(`/v6/domains/${encodeURIComponent(hostname)}/config`, "GET", { projectIdOrName: projectId }).then(json).then(data => configuration.parse(data)),
        lookup(proof.name).catch(() => []),
      ]);
      const owned = answers.some(chunks => chunks.join("") === proof.value);
      if (verify && owned && !domain.verified) {
        const result = await api(`${path}/verify`, "POST");
        // A verification challenge can still be propagating.
        if (result.status !== 400) domain.verified = (await json(result)).verified === true;
      }
      const records = [proof, ...routingRecords(domain, config)];
      if (!domain.verified) for (const challenge of domain.verification ?? []) {
        if (challenge.type === "TXT") records.push({ type: "TXT", name: challenge.domain, value: challenge.value });
      }
      const ready = owned && domain.verified && !config.misconfigured && ["A", "CNAME", "http"].includes(config.configuredBy ?? "");
      if (!ready) return { hostname, status: "pending", records };
      // Ownership and routing are settled. Failing here would keep a verified domain from ever opening.
      return { hostname, status: await hasCertificate(hostname).catch(() => false) ? "live" : "issuing", records };
    },
  };
}
