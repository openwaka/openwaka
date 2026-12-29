import { eveMemoryObjectKey, type ObjectStore } from "@waka/db";
import { defaultNamespace } from "eve/memory";

/** Only expose entries from the pinned fileMemory format. Never fall back to showing raw storage. */
function personalEntries(content: string) {
  const [header, ...lines] = content.split("\n");
  const version = /^<!-- eve-memory-file-v1 lastAllocatedIndex=(-?\d+) -->$/.exec(header);
  if (!version || !Number.isSafeInteger(Number(version[1])) || lines.pop() !== "") throw new Error("Unsupported memory document");
  let previous = -1;
  return lines.map(line => {
    const entry = /^(\d+): ([\s\S]+)$/.exec(line);
    if (!entry || Number(entry[1]) <= previous || Number(entry[1]) > Number(version[1])) {
      throw new Error("Invalid memory entry");
    }
    previous = Number(entry[1]);
    return entry[2];
  });
}

export async function readPersonalMemory(objects: ObjectStore, orgId: string, memberId: string, signal: AbortSignal) {
  const env = process.env;
  if ((env.VERCEL_TARGET_ENV || env.VERCEL_ENV) === "preview" &&
      !(env.VERCEL_GIT_COMMIT_REF || env.VERCEL_DEPLOYMENT_ID || env.VERCEL_URL)) {
    throw new Error("Missing preview identity");
  }
  const namespace = defaultNamespace({ appRoot: "openwaka", node: "__root__", slot: "personal" });
  const key = eveMemoryObjectKey("personal", [orgId, memberId], env, namespace);
  const file = await objects.get(key, signal, undefined, 1024 * 1024);
  return file ? personalEntries(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes)) : [];
}
