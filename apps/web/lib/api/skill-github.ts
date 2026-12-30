import { createHash } from "node:crypto";
import { readImportBytes } from "./skill-import-body";
import { normalizeUploadPath, type UploadFile } from "./skill-upload";

type Entry = { path: string; type: string; mode: string; sha: string; size?: number };
type Result = { github: string; commit: string; directories: string[]; directory?: string; files?: UploadFile[] };

const SHA = /^[a-f0-9]{40}$/;
const MAX_LIST_BYTES = 12_000_000;

class MovedRepository extends Error {
  constructor(readonly id: string) { super("The repository moved."); }
}

async function githubBytes(url: string, max: number, signal: AbortSignal, accept: string, allowMissing = false) {
  const discover = url.startsWith("https://api.github.com/repos/");
  const response = await fetch(url, { headers: { Accept: accept }, redirect: discover ? "manual" : "error", cache: "no-store", signal });
  if (discover && response.status === 301) {
    await response.body?.cancel();
    const location = response.headers.get("location") ?? "";
    const id = /^https:\/\/api\.github\.com\/repositories\/(\d+)\/(?:commits|git\/trees|git\/ref\/heads)\//.exec(location)?.[1];
    if (!id) throw new Error("Unexpected GitHub repository redirect.");
    throw new MovedRepository(id);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (allowMissing && [404, 422].includes(response.status)) return null;
    throw new Error(`GitHub could not read the public repository (HTTP ${response.status}).`);
  }
  return readImportBytes(response.body, max);
}

// Git preserves the original spelling of a path. Only Unicode composition may change when storing it.
const isRepositoryPath = (path: string) => path.length > 0 && normalizeUploadPath(path) === path.normalize("NFC");
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

function parseRepository(url: string) {
  const invalid = "Use a public github.com repository or directory URL.";
  if (url.length > 2048) throw new Error(invalid);
  let link: URL;
  let parts: string[];
  try {
    link = new URL(url);
    parts = link.pathname.replace(/\/$/, "").slice(1).split("/").map(decodeURIComponent);
  } catch (error) {
    if (error instanceof TypeError || error instanceof URIError) throw new Error(invalid);
    throw error;
  }
  const [owner, repo, kind, ...segments] = parts;
  // GitHub links can encode slashes inside the first (revision) segment.
  const components = segments.flatMap((segment, index) => index === 0 ? segment.split("/") : [segment]);
  if (link.origin !== "https://github.com" || link.username || link.password ||
      !owner || !/^[a-z\d-]+$/i.test(owner) || !repo || !/^[\w.-]+$/.test(repo) || /^\.+$/.test(repo) ||
      (kind !== undefined && (kind !== "tree" || !segments.length)) ||
      components.some((s) => !s || s === "." || s === ".." || /[\\/]/.test(s) || Array.from(s).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))) {
    throw new Error(invalid);
  }
  return { repository: `${owner}/${repo}`, segments };
}

/** A tree URL does not mark the end of a slash-containing branch or tag. Resolve prefixes only during discovery. */
async function resolveRevision(api: string, segments: string[], signal: AbortSignal) {
  for (let n = 1; n <= Math.min(Math.max(segments.length, 1), 16); n++) {
    const ref = segments.slice(0, n).join("/") || "HEAD";
    const bytes = await githubBytes(`${api}/commits/${encodeURIComponent(ref)}`, 64, signal, "application/vnd.github.sha", true);
    if (bytes === null) continue;
    const commit = bytes.toString().trim();
    if (!SHA.test(commit)) throw new Error("GitHub did not return a commit.");
    return { commit, ref, root: segments.slice(n).join("/") };
  }
  throw new Error("GitHub could not resolve the branch or tag in this URL.");
}

/** Resolve one repository tree. Blobs are read lazily, always from the resolved commit. */
async function githubTree(url: string, pinned?: string) {
  const { repository, segments } = parseRepository(url);
  const signal = AbortSignal.timeout(90_000);
  if (pinned !== undefined && (!SHA.test(pinned) || (segments.length && segments[0] !== pinned))) {
    throw new Error("Use the commit and repository URL returned by the preview.");
  }
  return withRepository(repository, signal, name => repositoryTree(name, segments, signal, pinned));
}

async function withRepository<T>(repository: string, signal: AbortSignal, read: (name: string) => Promise<T>): Promise<T> {
  try {
    return await read(repository);
  } catch (error) {
    if (!(error instanceof MovedRepository)) throw error;
    // Look up the numeric repository id once. Never forward a request to a supplied redirect URL.
    const meta = await githubBytes(`https://api.github.com/repositories/${error.id}`, 256_000, signal, "application/vnd.github+json");
    const name = JSON.parse(meta!.toString()).full_name;
    if (typeof name !== "string" || parseRepository("https://github.com/" + name).repository !== name) throw new Error("Invalid repository.");
    return read(name);
  }
}

async function repositoryTree(repository: string, segments: string[], signal: AbortSignal, pinned?: string) {
  const api = `https://api.github.com/repos/${repository}`;
  const { commit, root, ref } = pinned !== undefined
    ? { commit: pinned, ref: undefined, root: segments.slice(1).join("/") }
    : await resolveRevision(api, segments, signal);
  const github = `https://github.com/${repository}/tree/${commit}${root ? "/" + encodePath(root) : ""}`;
  const treeRef = root ? `${commit}:${root}` : commit;
  const treeBytes = await githubBytes(`${api}/git/trees/${encodeURIComponent(treeRef)}?recursive=1`, MAX_LIST_BYTES, signal, "application/vnd.github+json");
  const tree = JSON.parse(treeBytes!.toString()) as { tree: Entry[]; truncated: boolean };
  if (tree.truncated || !Array.isArray(tree.tree)) throw new Error("GitHub returned an incomplete file listing.");
  const entries = tree.tree.filter((entry) => entry?.type === "blob" && typeof entry.path === "string");

  function file(entry: Entry, path: string): UploadFile {
    if (!isRepositoryPath(path) || !Number.isSafeInteger(entry.size) || entry.size! < 0 ||
        !SHA.test(entry.sha) || !["100644", "100755", "120000"].includes(entry.mode)) {
      throw new Error("GitHub returned an invalid file entry.");
    }
    return {
      path, size: entry.size!, executable: entry.mode === "100755", symlink: entry.mode === "120000",
      read: async () => {
        const raw = `https://raw.githubusercontent.com/${repository}/${commit}/${encodePath([root, entry.path].filter(Boolean).join("/"))}`;
        const bytes = (await githubBytes(raw, entry.size!, signal, "application/octet-stream"))!;
        const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
        if (sha !== entry.sha) throw new Error("GitHub returned bytes that differ from the previewed commit.");
        return bytes;
      },
    };
  }
  return { github, commit, root, ref, entries, file };
}

/** Unlike a single skill, a plugin can refer to files outside any one skill's directory. */
export async function githubFiles(url: string, pinned?: string) {
  const { github, commit, ref, entries, file } = await githubTree(url, pinned);
  return { github, commit, ref, files: entries.map(entry => file(entry, entry.path)) };
}

export function validBranch(name: unknown): name is string {
  return typeof name === "string" && name.length <= 1024 && name !== "HEAD" && !name.includes("..") &&
    !name.includes("@{") && !/[\s~^:?*[\]\\]/.test(name) &&
    name.split("/").every(s => !!s && !s.startsWith(".") && !s.endsWith(".") && !s.endsWith(".lock")) &&
    !Array.from(name).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
}

// Use the exact ref endpoint. A deleted branch must never fall back to a similarly named branch, tag or HEAD.
async function branchHead(api: string, branch: string, signal: AbortSignal): Promise<string | null> {
  if (!validBranch(branch)) throw new Error("Invalid branch.");
  const bytes = await githubBytes(api + "/git/ref/heads/" + encodePath(branch), 16_384, signal, "application/vnd.github+json", true);
  if (!bytes) return null;
  const { ref, object } = JSON.parse(bytes.toString());
  if (ref !== "refs/heads/" + branch || object?.type !== "commit" || typeof object.sha !== "string" || !SHA.test(object.sha)) throw new Error("Invalid branch head.");
  return object.sha;
}

/** Resolve the tracking source at discovery only. The preview itself always stays on its original commit. */
export async function pluginBranch(github: string, ref: string, commit: string) {
  if (SHA.test(ref.toLowerCase()) && commit === ref.toLowerCase()) return null;
  const api = "https://api.github.com/repos/" + parseRepository(github).repository;
  const signal = AbortSignal.timeout(20_000);
  let branch = ref;
  if (ref === "HEAD") {
    const repo = await githubBytes(api, 256_000, signal, "application/vnd.github+json");
    branch = JSON.parse(repo!.toString()).default_branch;
  }
  const head = await branchHead(api, branch, signal);
  if (head === commit) return branch;
  if (!head && /^[a-f0-9]{4,39}$/i.test(ref) && commit.startsWith(ref.toLowerCase())) return null;
  if (ref !== "HEAD") {
    // A branch can literally be named heads/x or tags/x. Strip a qualifier only when that lookup missed.
    const qualified = !head && /^(?:refs\/)?(heads|tags)\/(.+)$/.exec(ref);
    if (qualified && qualified[1] === "heads" && await branchHead(api, qualified[2], signal) === commit) return qualified[2];
    const tags = qualified && qualified[1] === "tags" ? [ref, qualified[2]] : [ref];
    for (const name of tags) {
      const tag = await githubBytes(api + "/git/ref/tags/" + encodePath(name), 16_384, signal, "application/vnd.github+json", true);
      if (tag && JSON.parse(tag.toString()).ref === "refs/tags/" + name) return null;
    }
  }
  throw new Error("Source moved during preview.");
}

/** Only the branch tip changes. Keep the repository and the selected directory from installation. */
export async function pluginBranchFiles(github: string, branch: string, pinned?: string) {
  const { repository, segments } = parseRepository(github);
  if (!SHA.test(segments[0])) throw new Error("Missing installed revision.");
  if (pinned !== undefined) {
    if (!SHA.test(pinned)) throw new Error("Invalid plugin revision.");
    const path = encodePath([pinned, ...segments.slice(1)].join("/"));
    return githubFiles("https://github.com/" + repository + "/tree/" + path, pinned);
  }
  const signal = AbortSignal.timeout(20_000);
  const { name, commit } = await withRepository(repository, signal, async name => ({
    name, commit: await branchHead("https://api.github.com/repos/" + name, branch, signal),
  }));
  if (!commit) throw new Error("Missing branch.");
  const path = encodePath([commit, ...segments.slice(1)].join("/"));
  return githubFiles("https://github.com/" + name + "/tree/" + path, commit);
}

/** Discover candidates and fetch only the selected skill, all from the same commit. */
export async function githubSkill(url: string, pinned?: string, selected?: string): Promise<Result> {
  const { github, commit, root, entries, file } = await githubTree(url, pinned);
  // The repository can organize packages under .agents/skills or .claude/skills. Junk filtering is relative to the selected package.
  const paths = entries.filter((entry) => entry.mode !== "120000" && entry.path.split("/").pop() === "SKILL.md" && isRepositoryPath(entry.path))
    .map((entry) => entry.path.split("/").slice(0, -1).join("/"));
  const directories = paths.map((path) => [root, path].filter(Boolean).join("/"));
  if (!directories.length) throw new Error("This directory contains no SKILL.md.");
  const directory = selected ?? (directories.length === 1 ? directories[0] : undefined);
  if (directory === undefined) return { github, commit, directories };
  const index = directories.indexOf(directory);
  if (index === -1) throw new Error("Select one of the listed skill directories.");
  const prefix = paths[index] ? paths[index] + "/" : "";
  const skills = new Set(paths);
  const files: UploadFile[] = [];
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix)) continue;
    const path = entry.path.slice(prefix.length);
    // A nested candidate is its own package.
    let parent = entry.path.lastIndexOf("/");
    while (parent > prefix.length && !skills.has(entry.path.slice(0, parent))) parent = entry.path.lastIndexOf("/", parent - 1);
    if (parent > prefix.length) continue;
    files.push(file(entry, path));
  }
  return { github, commit, directories, directory, files };
}
