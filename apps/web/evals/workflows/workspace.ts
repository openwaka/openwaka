import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { shareWorkflowFiles } from "../../../../scripts/e2e/fake-everyday.mjs";
import { blobs } from "../user-cases/storage";
import type { Actor } from "../user-cases/fixture";
import type { Live } from "../user-cases/live";
import { digest } from "../user-cases/live-files";

// Docker has no S3 mounts. Stage only the selected actor's objects before
// opening a session. Copy back the real output bytes at a turn boundary.
export async function workspace(f: Live, actor: Actor) {
  const [member] = await f.sql('SELECT role FROM member WHERE id=$1 AND "organizationId"=$2 AND "userId"=$3',
    actor.memberId, actor.orgId, actor.userId);
  if (!member || ![actor.orgId, actor.memberId].every(v => /^[\w-]+$/.test(v))) throw new Error("Invalid workspace actor");
  const store = (await blobs(f)).objects(), base = join(f.setup.blobs, "workflow-" + actor.orgId);
  const roots = [
    ["team", actor.orgId + "/team/workspace/"],
    ["skills", actor.orgId + "/team/skills/"],
    [actor.memberId, actor.orgId + "/member/" + actor.userId + "/workspace/"],
  ];
  for (const [folder, prefix] of roots) {
    const root = join(base, folder);
    await mkdir(root, { recursive: true });
    for await (const item of store.list(prefix)) {
      if (item.key.endsWith("/")) continue;
      const name = item.key.slice(prefix.length), path = join(root, name);
      if (!name || relative(root, path) !== name || name.startsWith("..")) throw new Error("Unexpected object path");
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, (await store.get(item.key))!.bytes);
    }
  }
  shareWorkflowFiles(base);
  await writeFile(join(f.setup.blobs, "workflow-active"), [actor.orgId, actor.memberId, member.role].join(" ") + "\n");
  return async () => {
    shareWorkflowFiles(base);
    const files = new Map<string, Buffer>();
    for (const [folder, prefix] of roots) {
      const root = join(base, folder);
      for (const item of await readdir(root, { recursive: true, withFileTypes: true })) {
        if (item.isDirectory()) continue;
        if (!item.isFile()) throw new Error("Unsupported workspace entry");
        const path = join(item.parentPath, item.name), key = prefix + relative(root, path);
        const bytes = await readFile(path);
        const original = await store.get(key);
        if (!original || digest(original.bytes) !== digest(bytes)) {
          if (folder === "skills" && member.role !== "admin") throw new Error("Unexpected team skill mutation");
          await store.put(key, bytes);
        }
        files.set(key, bytes);
      }
    }
    f.t.log(f.scrub({ files: [...files].map(([key, b]) => [key.includes("/team/") ? "team" : "member", b.length, digest(b)]) }));
    return files;
  };
}

export async function clearWorkspace(f: Live) {
  // Docker keeps the session's bind mounts until teardown. The local stack
  // removes each unique root with its blob directory once all sessions stop.
  await rm(join(f.setup.blobs, "workflow-active"), { force: true });
}
