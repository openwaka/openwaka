import freeEmailDomains from "free-email-domains";
import { parse } from "tldts";

/** Domains where anyone can open a mailbox. The named ones are missing from the package. */
export const publicMail = new Set([
  ...freeEmailDomains,
  "88.com", "globo.com", "hey.com", "hinet.net", "icloud.com.cn", "internet.ru", "mailbox.org", "msa.hinet.net", "narod.ru",
  "netvigator.com", "pchome.com.tw", "privaterelay.appleid.com", "seed.net.tw", "startmail.com", "vip.163.com",
  "vip.sina.com.cn", "vip.sohu.com", "vk.com", "wo.cn", "xmail.ru", "yandex.com.tr", "yandex.ua", "zoho.eu", "zoho.in",
]);

/** The registered domain behind an address, without subdomains. Null for a public mail provider or a name nobody can register. */
export function organizationMailDomain(email: string): string | null {
  const host = email.slice(email.lastIndexOf("@") + 1).trim().toLowerCase();
  if (publicMail.has(host)) return null;
  const { domain, isIcann, subdomain } = parse(host);
  // Providers also give addresses on their subdomains.
  if (!domain || !isIcann || publicMail.has(domain)) return null;
  // Microsoft gives every organization its own name under this domain.
  return domain === "onmicrosoft.com" && subdomain ? `${subdomain.split(".").at(-1)}.${domain}` : domain;
}
