import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { siteDomains } from "@waka/db/doc-source";
import { authBaseURL } from "../auth/origin";
import { docsPublicOrigin } from "../docs-origin";
import { previousAppHosts } from "../previous-hosts";

// The ownership challenge adds "_waka." to the DNS name.
export function docHostname(input: string, env: Record<string, string | undefined> = process.env): string | null {
  // URL parsing silently discards ports, paths, tabs and credentials. Accept only a hostname.
  if (!input || input.length > 1024 || /[\p{C}\p{Z}/\\?#%@:*\[\]]/u.test(input)) return null;
  const name = domainToASCII(input).toLowerCase().replace(/\.$/, "");
  if (!name.includes(".") || name.length > 247 || isIP(name) ||
      name.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /(?:^|\.)(?:localhost|vercel\.app)$/.test(name)) return null;
  // Names below the deployment's own hosts belong to its operator, not to a team.
  const reserved = [authBaseURL(env), docsPublicOrigin(env), ...siteDomains(env), env.VERCEL_PROJECT_PRODUCTION_URL,
    env.VERCEL_BRANCH_URL, env.VERCEL_URL, env.WAKA_DOCS_PUBLIC_ORIGIN, env.NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN, ...previousAppHosts(env)];
  return reserved.some(value => {
    if (!value) return false;
    const url = URL.parse(value.includes("://") ? value : `https://${value}`);
    const own = url?.hostname.replace(/\.$/, "");
    return !!own && (name === own || name.endsWith("." + own));
  }) ? null : name;
}
