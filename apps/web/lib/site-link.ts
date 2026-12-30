// Published Site ids come from reserveSiteDoc. Previews and user-owned domains stay external.
const siteId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

// A configured Site domain uses all 128 UUID bits in a fixed-width base36 label.
function siteUuid(label: string) {
  if (!/^[a-z0-9]{25}$/.test(label)) return null;
  let value = BigInt(0);
  for (const char of label) value = value * BigInt(36) + BigInt(parseInt(char, 36));
  const hex = value.toString(16).padStart(32, "0");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export function siteLink(href: string, domain?: string) {
  const url = URL.parse(href);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const [label, ...suffix] = url.hostname.split(".");
  const parent = suffix.join(".");
  const docId = parent === "vercel.app" && label?.startsWith("waka-site-") ? label.slice(10)
    : label && parent && parent === domain?.trim().toLowerCase().replace(/\.$/, "") ? siteUuid(label) : null;
  if (!docId || !siteId.test(docId)) return null;
  const query = new URLSearchParams({ host: url.hostname, to: url.pathname + url.search + url.hash });
  return { docId, origin: url.origin, open: `/api/sites/${docId}/open?${query}` };
}
