import { isPluginSkillName, SKILL_FILE, type ObjectStore } from "@waka/db";
import { installedPlugins, packageKey, pluginSkillName } from "../../lib/api/plugin-store";
import { isJunkPath, zipUploadFiles } from "../../lib/api/skill-upload";
import { evaluateBooleanFlag } from "../../lib/feature-flags";

// Keep command completion cheap. The index contains only the skills accepted at install time.
export async function enabledPluginSkills(objects: ObjectStore, orgId: string) {
  try {
    if (!await evaluateBooleanFlag("plugin-preview", false, { team: { id: orgId } })) return [];
    const items = await installedPlugins(objects, orgId);
    return items.filter(item => item.enabled && !item.removing).flatMap(item =>
      item.skills.map(({ path, name }) => ({
        path, name, key: packageKey(orgId, item), command: pluginSkillName(item.name, name),
      }))).filter(skill => isPluginSkillName(skill.command));
  } catch {
    console.warn("Could not read installed plugin skills");
    return [];
  }
}

// Share a single read across all skills in an installation, without serializing files into a turn memo.
export function pluginArchives(objects: ObjectStore) {
  const archives = new Map<string, Promise<Map<string, Uint8Array>>>();
  async function read(key: string) {
    const files = new Map<string, Uint8Array>();
    try {
      const archive = await objects.get(key);
      if (archive) for (const file of zipUploadFiles(archive.bytes)) {
        if (!file.symlink && file.path.startsWith("skills/") && !isJunkPath(file.path)) {
          files.set(file.path, await file.read());
        }
      }
    } catch {
      files.clear();
      console.warn("Could not load plugin skills");
    }
    return files;
  }
  return (key: string) => {
    if (!archives.has(key)) archives.set(key, read(key));
    return archives.get(key)!;
  };
}

export function pluginAssets(files: Map<string, Uint8Array>, manifest: string, body: string) {
  const prefix = manifest.slice(0, -SKILL_FILE.length);
  const paths = new Map<string, string>();
  for (const entry of files.keys()) {
    if (entry === manifest) continue;
    if (entry.startsWith(prefix)) paths.set(entry.slice(prefix.length), entry);
    else {
      // Some packages share references across skills. Include only files named in this skill.
      const relative = entry.slice("skills/".length);
      if (/^[^/]+\/references\//.test(relative) && body.includes(relative) && !paths.has(relative)) {
        paths.set(relative, entry);
      }
    }
  }
  // A sibling's references are mounted inside this skill. Point at their mounted names
  // without rewriting links to missing files, more distant relatives or unrelated URLs.
  for (const [path, entry] of paths) {
    if (entry !== "skills/" + path) continue;
    body = body.replaceAll("../" + path, (match, offset: number) => {
      const before = body[offset - 1] ?? "", after = body[offset + match.length] ?? "";
      return /[\w./-]/.test(before) || /[\w/-]/.test(after) ||
        (after === "." && /\w/.test(body[offset + match.length + 1] ?? "")) ? match : path;
    });
  }
  return { body, files: Array.from(paths, ([path, entry]) => ({ path, entry })) };
}
