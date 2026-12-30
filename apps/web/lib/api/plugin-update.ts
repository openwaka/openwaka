import type { selectPlugin } from "./plugin-preview";
import { zipUploadFiles } from "./skill-upload";

type Package = NonNullable<Awaited<ReturnType<typeof selectPlugin>>>;

function difference(before: string[], after: string[]) {
  const old = new Set(before), next = new Set(after);
  return { added: after.filter(name => !old.has(name)), removed: before.filter(name => !next.has(name)) };
}

/** Compare regular files by relative path, executable bit and bytes. Never send file contents or server settings. */
export async function comparePlugin(installed: Package["plugin"], archive: Uint8Array, candidate: Package) {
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
