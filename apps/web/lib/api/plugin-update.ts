import { captureProductEvent } from "../analytics/product-server";
import { pluginPreviewEnabled } from "../feature-flags";
import { workspaceBlobStore } from "./blob-runtime";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { selectPlugin } from "./plugin-preview";
import { installedPlugins, packageKey, rememberPluginBranch } from "./plugin-store";
import { pluginBranchFiles, validBranch } from "./skill-github";
import { SKILL_UPLOAD_LIMITS, zipUploadFiles } from "./skill-upload";

type Package = NonNullable<Awaited<ReturnType<typeof selectPlugin>>>;

function difference(before: string[], after: string[]) {
  const old = new Set(before), next = new Set(after);
  return { added: after.filter(name => !old.has(name)), removed: before.filter(name => !next.has(name)) };
}

/** Compare regular files by relative path, executable bit and bytes. Never send file contents or server settings. */
async function comparePlugin(installed: Package["plugin"], archive: Uint8Array, candidate: Package) {
  const { plugin, contents } = candidate;
  const previous = new Map(zipUploadFiles(archive).map(file => [file.path, file]));
  const changes = new Set<string>();
  const files = { added: 0, modified: 0, removed: 0 };
  for (const file of contents) {
    const old = previous.get(file.path);
    if (!old) files.added++;
    else {
      previous.delete(file.path);
      if (!!old.executable === !!file.executable && old.size === file.bytes.length &&
          Buffer.from(file.bytes).equals(await old.read())) continue;
      files.modified++;
    }
    changes.add(file.path);
  }
  files.removed = previous.size;
  for (const path of previous.keys()) changes.add(path);

  const before = new Map(installed.skills.map(skill => [skill.name, skill.path]));
  const skills = difference([...before.keys()], plugin.skills.map(skill => skill.name));
  const paths = [...changes];
  const modified = plugin.skills.filter(({ name, path }) => {
    if (!before.has(name)) return false;
    const directory = path.slice(0, -"SKILL.md".length);
    return before.get(name) !== path || paths.some(p => p.startsWith(directory));
  }).map(skill => skill.name);
  const services = (pkg: Package["plugin"]) => pkg.connections.map(c => c.name + " · " + c.domain);
  return {
    changed: changes.size > 0, files, version: plugin.version,
    skillFilesChanged: paths.some(path => path.startsWith("skills/")),
    skills: { ...skills, modified }, services: difference(services(installed), services(plugin)),
    scripts: plugin.scripts.filter(path => changes.has(path)).length,
  };
}

export type PluginComparison = Awaited<ReturnType<typeof comparePlugin>>;

/** The same read-only comparison serves chat and the console. Only the console accepts an upload or branch choice. */
export async function checkPluginUpdate(actor: OrgActor, id: string, zip: FormDataEntryValue | null = null, choice: FormDataEntryValue | null = null) {
  if (!isOrgAdminRole(actor.role)) return { ok: false, error: "forbidden", status: 403 } as const;
  if (!await pluginPreviewEnabled(actor.organizationId)) return { ok: false, error: "not_found", status: 404 } as const;
  const orgId = actor.organizationId;
  const objects = workspaceBlobStore().objects();
  const item = (await installedPlugins(objects, orgId)).find(p => p.id === id && !p.removing);
  if (!item) return { ok: false, error: "not_found", status: 404 } as const;
  const record = (outcome: "changed" | "same" | "unavailable" | "invalid" | "conflict") => {
    captureProductEvent("waka_plugin_update_checked", { orgId, userId: actor.userId, source: actor.source },
      { source_kind: item.github ? "github" : "zip", outcome });
  };
  const fail = (outcome: "invalid" | "unavailable" | "conflict", error: string, status = 400) => {
    record(outcome);
    return { ok: false, error, status } as const;
  };
  const invalid = () => fail("invalid", "invalid_package");
  const unavailable = () => fail("unavailable", "source");
  if (actor.source === "agent" && (choice !== null || zip !== null || !item.github || !item.branch)) return invalid();
  let candidate;
  if (item.github) {
    const branch = item.branch === undefined ? choice : item.branch;
    if (zip !== null || (choice !== null && item.branch !== undefined) || !validBranch(branch)) return invalid();
    try {
      const repo = await pluginBranchFiles(item.github, branch);
      const files = item.directory ? repo.files.filter(f => f.path.normalize("NFC").startsWith(item.directory + "/")) : repo.files;
      candidate = await selectPlugin(files, item.directory);
    } catch { return unavailable(); }
  } else {
    if (!(zip instanceof File) || choice !== null) return invalid();
    if (zip.size > SKILL_UPLOAD_LIMITS.zipBytes) return fail("invalid", "too_large", 413);
    try { candidate = await selectPlugin(zipUploadFiles(new Uint8Array(await zip.arrayBuffer())), item.directory, true); }
    catch { return invalid(); }
  }
  if (!candidate || candidate.plugin.name !== item.name) return item.github ? unavailable() : invalid();
  const archive = await objects.get(packageKey(orgId, item));
  if (!archive) return unavailable();
  const diff = await comparePlugin(item, archive.bytes, candidate).catch(() => null);
  if (!diff) return unavailable();
  if (typeof choice === "string" && !await rememberPluginBranch(objects, orgId, id, choice)) {
    return fail("conflict", "conflict", 409);
  }
  record(diff.changed ? "changed" : "same");
  return { ok: true, diff } as const;
}
