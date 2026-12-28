import type { Web } from "../user-cases/fixture";
import { route } from "../user-cases/storage";
export const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
export const bash = (command: string) => [{ toolName: "bash", input: { command } }];
export const send = (path: string) => [{ toolName: "send_file", input: { path } }];
export function download(web: Web, url: string, range?: string) {
  const link = new URL(url);
  if (link.origin !== web.f.setup.slack.origin || !link.pathname.startsWith("/api/orgs/" + web.actor.orgId + "/files/"))
    throw new Error("Wrong file origin or owner");
  const [hash, name] = link.pathname.split("/").slice(-2);
  return route("orgs/[orgId]/files/[hash]/[filename]", {
    orgId: web.actor.orgId, hash, filename: decodeURIComponent(name),
  }, web.cookie, { query: link.search, headers: range ? { range } : {} });
}
