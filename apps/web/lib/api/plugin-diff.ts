import { diffLines } from "../line-diff";
import { changedPluginServices, type selectPlugin } from "./plugin-preview";
import { zipUploadFiles } from "./skill-upload";

type Package = NonNullable<Awaited<ReturnType<typeof selectPlugin>>>;

function difference(before: string[], after: string[]) {
  const old = new Set(before), next = new Set(after);
  return { added: after.filter(name => !old.has(name)), removed: before.filter(name => !next.has(name)) };
}

/** Only the admin web review gets text. Only valid SKILL.md entries can supply it. */
async function skillChanges(names: string[], oldPaths: Map<string, string>, oldFiles: ReturnType<typeof zipUploadFiles>,
  candidate: Package, changedFiles: string[]) {
  const before = new Map(oldFiles.map(file => [file.path, file]));
  const after = new Map(candidate.contents.map(file => [file.path, file.bytes]));
  const paths = new Map(candidate.plugin.skills.map(skill => [skill.name, skill.path]));
  const result = [];
  let remaining = 120_000;
  const decoder = new TextDecoder();
  for (const name of names) {
    const old = before.get(oldPaths.get(name) ?? "");
    const next = after.get(paths.get(name) ?? "");
    const a = old && decoder.decode(await old.read());
    const b = next && decoder.decode(next);
    // Bound both the diff worker and the response. Unusually large changes link back to the original package.
    const budget = Math.min(24_000, remaining);
    const large = !budget || (a?.length ?? 0) + (b?.length ?? 0) > 200_000;
    const changes = large ? [] : a === undefined ? b!.split(/\r?\n/).map(line => "+ " + line)
      : b === undefined ? a.split(/\r?\n/).map(line => "- " + line) : diffLines(a, b);
    const lines: string[] = [];
    let size = 0;
    for (const line of changes) {
      if (lines.length >= 400 || size + line.length + 1 > budget) break;
      lines.push(line);
      size += line.length + 1;
    }
    remaining -= size;
    const otherFilesChanged = [oldPaths.get(name), paths.get(name)].some(path =>
      path && changedFiles.some(file => file !== path && file.startsWith(path.slice(0, -"SKILL.md".length))));
    result.push({ name, lines, truncated: large || lines.length < changes.length, ...(otherFilesChanged && { otherFilesChanged }) });
  }
  return result;
}

/** Compare regular files by relative path, executable bit and bytes. Never expose server settings. */
export async function comparePlugin(installed: Package["plugin"], archive: Uint8Array, candidate: Package, details: boolean) {
  const { plugin, contents } = candidate;
  const oldFiles = zipUploadFiles(archive);
  const previous = new Map(oldFiles.map(file => [file.path, file]));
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
  const serviceDiff = difference(services(installed), services(plugin));
  const updated = installed.connections.length && plugin.connections.length
    ? await changedPluginServices(oldFiles, contents.map(({ path, bytes }) => ({ path, size: bytes.length, read: async () => bytes })))
    : new Set<string>();
  const revised = plugin.connections.filter(c => updated.has(c.name) &&
    installed.connections.some(p => p.name === c.name && p.domain === c.domain)).map(c => c.name + " · " + c.domain);
  const instructions = details ? await skillChanges([...skills.added, ...modified, ...skills.removed], before, oldFiles, candidate, paths) : undefined;
  return {
    ...(instructions && { instructions }),
    changed: changes.size > 0, files, version: plugin.version,
    skillFilesChanged: paths.some(path => path.startsWith("skills/")),
    skills: { ...skills, modified }, services: { ...serviceDiff, modified: revised },
    scripts: plugin.scripts.filter(path => changes.has(path)).length,
  };
}

export type PluginComparison = Awaited<ReturnType<typeof comparePlugin>>;
