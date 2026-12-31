import { SERVICE_ID_RE } from "@waka/protocol/web-chat";
import { SKILL_FILE, validateSkillFile } from "@waka/db";
import { normalizeMcpHeaders, validateMcpUrl } from "@waka/connector-client/mcp";
import { isDeepStrictEqual } from "node:util";
import sharp from "sharp";
import { z } from "zod";

import { normalizeUploadPath, readSkillUpload, SKILL_UPLOAD_LIMITS, type UploadFile } from "./skill-upload";

const alternate = ".claude-plugin/plugin.json";
const schemas = "https://agent-plugins.org/schemas/";
const versions = ["1.0.0", "1.1.0"];
const object = z.record(z.string(), z.unknown());
const extensions = z.record(z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i), object);
const text = z.string().optional();
const metadata = z.object({
  name: z.string().regex(/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/),
  version: text, description: text, homepage: text, repository: text, license: text,
  author: z.strictObject({ name: text, email: text, url: text }).optional(),
  keywords: z.array(z.string()).optional(),
});
const portable = metadata.extend({ $schema: z.string(), extensions: extensions.optional() });
const current = portable.extend({ displayName: text, privacyPolicyUrl: text, termsOfServiceUrl: text });
// Some alternate packages also publish these fields. Keep accepting older packages with other metadata types.
const legacy = metadata.extend({
  $schema: text, mcpServers: z.unknown().optional(), hooks: z.unknown().optional(),
  displayName: text.catch(undefined), privacyPolicyUrl: text.catch(undefined), termsOfServiceUrl: text.catch(undefined),
});

type FileMap = Map<string, UploadFile>;
type Issue = { name: string; reason: string };
type Connection = { name: string; domain: string; oauth?: true };

async function document(file: UploadFile) {
  try {
    return object.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.read())));
  } catch {
    throw new Error("Cannot read " + file.path + " as a JSON object.");
  }
}

// Never request the policy document. Keep section anchors on valid publisher links.
function policy(raw: unknown) {
  return typeof raw === "string" && validateMcpUrl(raw).ok ? new URL(raw).href : undefined;
}

async function manifest(files: FileMap, useStandard: boolean) {
  const standard = useStandard ? files.get("plugin.json") : undefined;
  const manifestFile = standard ?? files.get(alternate);
  if (!manifestFile) throw new Error("Missing plugin manifest.");
  const raw = await document(manifestFile);
  const spec = standard && versions.find(v => raw.$schema === schemas + v + "/plugin.schema.json");
  if (standard && !spec) throw new Error("Missing or unsupported plugin.json $schema.");
  const schema = !standard ? legacy : spec === "1.1.0" ? current : portable;
  const result = schema.safeParse(raw);
  if (!result.success) throw new Error("Invalid plugin field: " + result.error.issues[0].path.join("."));
  const ignored = Object.keys(raw).filter(key => !Object.hasOwn(schema.shape, key));
  const { name, author, version, description, license } = result.data;
  const displayName = "displayName" in result.data && typeof result.data.displayName === "string" ? result.data.displayName : undefined;
  const privacyPolicyUrl = policy("privacyPolicyUrl" in result.data && result.data.privacyPolicyUrl);
  const termsOfServiceUrl = policy("termsOfServiceUrl" in result.data && result.data.termsOfServiceUrl);
  return { spec, raw, info: { name, author: author?.name, version, description, displayName, license, ignored, privacyPolicyUrl, termsOfServiceUrl } };
}

// Preview describes endpoints. It never returns server configuration, sends headers or contacts the server.
async function services(files: FileMap, manifestSpec: string | undefined, raw: Record<string, unknown>, skipped: Issue[],
  declarations = new Map<string, unknown>(), endpoints?: Map<string, string>) {
  const connections = new Map<string, Connection>();
  // Dual packages can ship only the alternate server file. A standalone dotfile may be for local development.
  const spec = manifestSpec && !files.has("mcp.json") && files.has(alternate) ? undefined : manifestSpec;
  const config = files.get(spec ? "mcp.json" : ".mcp.json");
  const endpoint = {
    type: z.literal(spec ? "streamable-http" : "http"),
    url: z.string(), headers: z.record(z.string(), z.string()).optional(),
  };
  const remote = spec
    ? z.strictObject({ ...endpoint, ...(spec === "1.1.0" ? { extensions: extensions.optional() } : {}) })
    : z.object({ ...endpoint, oauth: z.unknown().optional() });
  function add(value: unknown) {
    const list = object.safeParse(value);
    if (!list.success) throw new Error("Invalid server list");
    for (const [name, server] of Object.entries(list.data)) {
      const data = object.safeParse(server).data;
      const reason = data?.type === "stdio" || data?.command ? "local_program" : data?.type === "sse" ? "unsupported_transport" : undefined;
      if (reason) {
        skipped.push({ name, reason });
        continue;
      }
      const parsed = remote.safeParse(server).data;
      const url = validateMcpUrl(parsed?.url);
      if (!name.trim() || /[\u0000-\u001f\u007f]/.test(name) || Buffer.byteLength(name) > 1024 ||
          !url.ok || [...new URL(url.url).searchParams.keys()].some(key => /^(?:api[_-]?key|key|token|access_token|secret|password|authorization)$/i.test(key)) ||
          !normalizeMcpHeaders(parsed?.headers ?? {})) {
        skipped.push({ name, reason: "invalid_server" });
        continue;
      }
      if (connections.has(name)) {
        if (!isDeepStrictEqual(declarations.get(name), parsed)) skipped.push({ name, reason: "duplicate_server" });
        continue;
      }
      declarations.set(name, parsed);
      // Only the validated endpoint is usable at installation. Credentials and client settings must come from an admin.
      endpoints?.set(name, url.url);
      connections.set(name, { name, domain: new URL(url.url).host, ...(!spec && !!data?.oauth && { oauth: true as const }) });
    }
  }
  if (config) {
    try {
      const data = await document(config);
      if (spec && (data.$schema !== schemas + spec + "/mcp.schema.json" ||
        Object.keys(data).some(key => key !== "$schema" && key !== "mcpServers"))) throw new Error("Invalid configuration");
      add(spec || Object.hasOwn(data, "mcpServers") ? data.mcpServers : data);
    } catch { skipped.push({ name: config.path, reason: "invalid_config" }); }
  }
  if (!manifestSpec && raw.mcpServers !== undefined && raw.mcpServers !== "./.mcp.json") {
    try { add(raw.mcpServers); }
    catch { skipped.push({ name: "mcpServers", reason: "unsupported_config" }); }
  }
  return [...connections.values()];
}

/** Compare declarations in memory. Only the names of changed services may leave this function. */
export async function changedPluginServices(previous: UploadFile[], next: UploadFile[]) {
  async function declarations(input: UploadFile[]) {
    const { standards } = await groupPlugins(input);
    const files = new Map(input.map(file => [file.path, file]));
    const { spec, raw } = await manifest(files, standards.has(""));
    const result = new Map<string, unknown>();
    await services(files, spec, raw, [], result);
    return result;
  }
  const [a, b] = await Promise.all([declarations(previous), declarations(next)]);
  return new Set([...b.keys()].filter(name => a.has(name) && !isDeepStrictEqual(a.get(name), b.get(name))));
}

async function icon(file?: UploadFile) {
  if (!file) return;
  try {
    const bytes = await file.read();
    if (!Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return;
    const png = await sharp(bytes, { limitInputPixels: 4096 * 4096 }).resize(96, 96, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
    return "data:image/png;base64," + png.toString("base64");
  } catch { return; }
}

async function preview(directory: string, entries: UploadFile[], standard: boolean,
  options?: { endpoints?: Map<string, string>; read?: { name: string; text?: string } }) {
  const files: FileMap = new Map();
  const limits = SKILL_UPLOAD_LIMITS;
  const skipped: Issue[] = [];
  let bytes = 0;
  for (const file of entries) {
    if (file.symlink) {
      if (file.path === "plugin.json") throw new Error("The manifest must be a regular file.");
      skipped.push({ name: file.path, reason: "symlink" });
      continue;
    }
    if (files.has(file.path)) throw new Error("Duplicate file: " + file.path);
    if (files.size >= limits.files) throw new Error("A plugin may contain at most 100 files.");
    if (file.size > limits.fileBytes) throw new Error(file.path + " exceeds 1 MB.");
    bytes += file.size;
    files.set(file.path, file);
  }
  if (bytes > limits.totalBytes) throw new Error("A plugin may contain at most 100 files and 5 MB.");
  const { spec, raw, info } = await manifest(files, standard);
  const hooks = spec ? "hooks.json" : "hooks/hooks.json";
  if (files.has(hooks) || (!spec && raw.hooks !== undefined)) skipped.push({ name: hooks, reason: "hooks" });
  if (files.has("skills")) skipped.push({ name: "skills", reason: "expected_directory" });
  const connections = await services(files, spec, raw, skipped, undefined, options?.endpoints);
  const skills: Array<{ name: string; description: string; path: string; connectors?: string[] }> = [];
  const scripts = [];
  for (const [path, entry] of files) {
    if (entry.executable || /(^|\/)scripts\//.test(path) || /\.(sh|bat|ps1|py|[cm]?js|ts|rb)$/i.test(path)) scripts.push(path);
    if (!/^skills\/[^/]+\/SKILL\.md$/.test(path)) continue;
    const prefix = path.slice(0, -"SKILL.md".length);
    const skill = await readSkillUpload({ files: [...files.values()].filter(f => f.path.startsWith(prefix))
      .map(file => ({ ...file, path: file.path.slice(prefix.length) })) });
    if (!skill.ok) skipped.push({ name: prefix.slice(0, -1), reason: skill.reason });
    else if (skills.some(s => s.name === skill.upload.name)) skipped.push({ name: prefix.slice(0, -1), reason: "duplicate_skill" });
    else {
      const { name, description, files } = skill.upload;
      // Only catalog IDs can become links. Do not turn arbitrary publisher metadata into destinations.
      const connectors = [...new Set(skill.upload.connectors.map(id => id.toLowerCase()).filter(id => SERVICE_ID_RE.test(id)))];
      skills.push({ name, description, path, ...(connectors.length ? { connectors } : {}) });
      // Keep the file out of package summaries, stored metadata and ordinary preview responses.
      if (options?.read?.name === name) {
        options.read.text = new TextDecoder().decode(files.find(file => file.path === SKILL_FILE)!.bytes);
      }
    }
  }
  const summary = { directory, ...info, icon: await icon(files.get("assets/icon.png")), fileCount: files.size, bytes,
    skills, connections, scripts, skipped };
  if (!skills.length && !connections.length) return { ...summary, ok: false as const, error: "No supported skills or services." };
  return { ...summary, ok: true as const };
}

/** Group by the nearest package root, so nested and sibling plugins have independent limits and failures. */
async function groupPlugins(input: UploadFile[]) {
  const groups = new Map<string, UploadFile[]>();
  const standards = new Set<string>();
  let cachedBytes = 0;
  const entries: UploadFile[] = [];
  for (const file of input) {
    const path = normalizeUploadPath(file.path);
    if (path === null) throw new Error("Invalid archive path.");
    if (!path || /(^|\/)(\.git|__MACOSX|node_modules|\.DS_Store)(\/|$)/.test(path)) continue;
    const entry = { ...file, path };
    entries.push(entry);
    if (path !== "plugin.json" && !path.endsWith("/plugin.json")) continue;
    const alt = path.endsWith("/" + alternate) || path === alternate;
    const root = path.slice(0, -(alt ? alternate : "plugin.json").length);
    if (root.split("/").some(part => part.startsWith("."))) continue;
    if (!alt) {
      // Other tools also use plugin.json. An unrelated file must not split its parent package.
      // Unreadable files and broken declarations still fail locally, without a silent fallback.
      if (!file.symlink && file.size <= SKILL_UPLOAD_LIMITS.fileBytes) {
        // Limit retained metadata across a multi-package repository. File reads remain pinned to the commit.
        if (cachedBytes + file.size <= SKILL_UPLOAD_LIMITS.totalBytes) {
          const bytes = Promise.resolve().then(() => file.read());
          entry.read = () => bytes;
          cachedBytes += file.size;
        }
        const json = await document(entry).catch(() => null);
        if (json && !(typeof json.$schema === "string" && json.$schema.startsWith(schemas))) continue;
      }
      standards.add(root);
    }
    groups.set(root, []);
  }
  for (const file of entries) {
    let prefix = file.path.slice(0, file.path.lastIndexOf("/") + 1);
    while (prefix && !groups.has(prefix)) prefix = prefix.slice(0, prefix.lastIndexOf("/", prefix.length - 2) + 1);
    groups.get(prefix)?.push({ ...file, path: file.path.slice(prefix.length) });
  }
  return { groups, standards, entries };
}

export async function previewPlugins(input: UploadFile[], offset = 0) {
  const { groups, standards, entries } = await groupPlugins(input);
  if (!groups.size) {
    const skills = entries.filter(f => !f.symlink && /(^|\/)SKILL\.md$/.test(f.path)).map(f => f.path);
    return { kind: skills.length ? "skills" as const : "empty" as const, skills, total: 0, plugins: [] };
  }
  const roots = [...groups.keys()].sort();
  const plugins = [];
  // Bound the response and skill and service reads for a repository containing many packages.
  for (const root of roots.slice(offset, offset + 10)) {
    const directory = root.slice(0, -1);
    try { plugins.push(await preview(directory, groups.get(root)!, standards.has(root))); }
    catch (error) { plugins.push({ directory, ok: false as const, error: error instanceof Error ? error.message : "Unreadable package." }); }
  }
  const next = offset + plugins.length;
  return { kind: "plugins" as const, total: roots.length, plugins, next: next < roots.length ? next : undefined };
}

/** Only a skill accepted by the same package preview can be opened. Do not accept a file path. */
export async function previewPluginSkill(input: UploadFile[], directory: string, name: string) {
  const { groups, standards } = await groupPlugins(input);
  const root = directory ? directory + "/" : "";
  const files = groups.get(root);
  if (!files) return null;
  const read: { name: string; text?: string } = { name };
  await preview(directory, files, standards.has(root), { read });
  if (read.text === undefined) return null;
  const checked = validateSkillFile(read.text, name);
  return checked.ok ? { text: read.text, instructions: checked.body } : null;
}

/** Keep a single package, including shared assets outside skill folders. Never copy sibling plugins. */
export async function selectPlugin(input: UploadFile[], directory: string, allowNewWrapper = false) {
  const { groups, standards } = await groupPlugins(input);
  // A re-uploaded ZIP often changes its sole enclosing directory with every version.
  const root = allowNewWrapper && groups.size === 1 ? [...groups.keys()][0] : directory ? directory + "/" : "";
  const files = groups.get(root);
  if (!files) return null;
  const cached = files.map(file => {
    let data: Promise<Uint8Array> | undefined;
    return { ...file, read: () => data ??= file.read() };
  });
  const endpoints = new Map<string, string>();
  const plugin = await preview(root.slice(0, -1), cached, standards.has(root), { endpoints });
  if (!plugin.ok) return null;
  const regular = cached.filter(file => !file.symlink);
  const contents = [];
  for (let i = 0; i < regular.length; i += 6) {
    contents.push(...await Promise.all(regular.slice(i, i + 6).map(async ({ path, read, executable, size }) => {
      const bytes = await read();
      if (bytes.byteLength !== size) throw new Error("Incomplete plugin file.");
      return { path, bytes, executable };
    })));
  }
  return { plugin, contents, endpoints };
}
