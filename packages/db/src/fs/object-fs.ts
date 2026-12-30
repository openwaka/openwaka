import { sha256Hex, type BlobStore } from "../blob-store";
import { ObjectTooLargeError, type ObjectInfo, type ObjectMeta, type ObjectStore } from "../object-store";
import { readFileLimits, type FileLimits } from "./limits";
import { cachedObject, rememberObject } from "./object-cache";
import {
  assertWorkspacePath,
  baseName,
  dirname,
  fsError,
  isWithin,
  joinPath,
  normalizePath,
  resolveVirtualPath,
  toRel,
  validatePath,
} from "./path";
import { fileScopeKey, type FileScope, type WorkspaceChild, type WorkspaceFileRef, type WorkspaceNode, type WriteOutcome } from "./scope";
import { sniffContentType } from "./sniff";

type FileContent = string | Uint8Array;
type MkdirOptions = { recursive?: boolean };
type RmOptions = { recursive?: boolean; force?: boolean };
type CpOptions = { recursive?: boolean };
type CreateExclusiveOptions = { directory: boolean; mode: number };

type ReadFileOptions = { encoding?: string | null };
type WriteFileOptions = { encoding?: string };
type NodeKind = "file" | "dir";

const FILE_MODE = 0o644;
const DIR_MODE = 0o755;
const DIR_CONTENT_TYPE = "application/x-directory";
/** S3 refuses a key longer than this many bytes. */
export const MAX_KEY_BYTES = 1024;
/** `listFilesUnder` stops here, as glob and grep expect. */
const LIST_LIMIT = 10_000;
/** How many objects one directory operation (remove, copy, move) may touch. */
const TREE_LIMIT = 10_000;
/** How long a scope's measured size is trusted before it is measured again. */
const USAGE_TTL_MS = 60_000;
/** Requests in flight at once when one call fans out over many objects. */
const FAN_OUT = 16;
/** `listChildEntries` reads each file's metadata only up to this many files. */
const LS_HEAD_LIMIT = 500;
/**
 * How long this instance trusts that nothing is at a path. A shell looks every command up in directories that do
 * not exist here (/usr/bin, /bin), so without this each command costs several requests that find nothing.
 */
const ABSENT_TTL_MS = 5_000;
/** How long this instance reuses what it just learned about a file. One command asks about the same file several times. */
const HEAD_TTL_MS = 1_000;

/** The key prefix under which a scope's files live, by path: `{org}/team/` or `{org}/member/{userId}/`. */
export function fileScopePrefix(scope: FileScope): string {
  return `${scope.organizationId}/${fileScopeKey(scope)}/`;
}

/** Immutable copies outside both sandbox mounts, addressed by the conversation's database ID. */
export function conversationFilePrefix(orgId: string, chatId: string): string {
  return `${orgId}/chat-files/${chatId}/`;
}

/**
 * The files of one scope, stored in an object store under their own paths.
 *
 * The bucket is the directory tree: `/workspace/outputs/a.txt` in the team's space is the object
 * `{org}/team/workspace/outputs/a.txt`. A sandbox that mounts the same prefix sees the same files.
 *
 * - A directory exists while an object lies under it. `mkdir` writes an empty object whose key ends with `/`,
 *   so an empty directory exists too. That is the marker S3 tools and mounts agree on.
 * - Metadata follows s3fs, so an s3fs mount of the prefix and this class read each other's files: `mode` is decimal
 *   and `mtime`, set by utimes, is in seconds (see `formatMtime`). Every file and directory marker written here
 *   carries `mode`. An object without `mode` is 0644; one without `mtime` has the time of its last write. No digest
 *   is stored: it is computed from the bytes when read.
 * - One call is atomic for one object only. A move or a recursive copy or remove is a series of calls, and a
 *   crash or another writer in between leaves a part of it done. Nothing is recoverable after a remove.
 * - Limits are approximate: the scope's size is measured by listing it, at most once a minute for an instance,
 *   so two writers together can pass a limit by what they wrote in that minute.
 */
export class ObjectFileSystem {
  readonly #scope: FileScope;
  readonly #objects: ObjectStore;
  readonly #limits: FileLimits;
  readonly #prefix: string;
  /** Paths this instance has seen to be directories. A directory another writer removed comes back when written into. */
  readonly #dirs = new Set<string>();
  /** Paths where this instance found neither a file nor a directory, until the given time. */
  readonly #absent = new Map<string, number>();
  /** What this instance last learned about a file, until the given time. Conditional writes do not rely on it: the store checks them. */
  readonly #heads = new Map<string, { meta: ObjectMeta; until: number }>();
  /** The same for directory markers. */
  readonly #markers = new Map<string, { meta: ObjectMeta | null; until: number }>();
  #usage: { bytes: number; paths: number; at: number } | null = null;

  /** `blobs` is the storage handle the agent and the web pass around; its path-addressed side is used. */
  constructor(input: { scope: FileScope; limits?: FileLimits } & ({ objects: ObjectStore } | { blobs: BlobStore })) {
    this.#scope = input.scope;
    this.#objects = "objects" in input ? input.objects : input.blobs.objects();
    this.#limits = input.limits ?? readFileLimits();
    this.#prefix = fileScopePrefix(input.scope);
  }

  /**
   * Forgets what this instance remembers about the scope: paths found empty, file and directory heads, known
   * directories and the measured size. For after another writer changed the scope, such as a sandbox's s3fs mount.
   * File contents stay cached: reads check their etag with the store anyway.
   */
  forgetCached(): void {
    this.#absent.clear();
    this.#heads.clear();
    this.#markers.clear();
    this.#dirs.clear();
    this.#usage = null;
  }

  resolvePath(base: string, path: string): string {
    return resolveVirtualPath(base, path);
  }

  async readFile(path: string, options?: ReadFileOptions | string): Promise<string> {
    return decodeBytes(await this.readFileBuffer(path), encodingOf(options));
  }

  async readFileBuffer(path: string): Promise<Uint8Array> {
    return (await this.readFileDigest(path)).bytes;
  }

  /** The bytes, their sha256, the stored content type and the etag (the token for a conditional write) from one read. The caller need not hash them again. */
  async readFileDigest(path: string): Promise<{ bytes: Uint8Array; sha256: string; contentType: string; etag: string }> {
    const abs = this.#check(path, "readFile");
    await this.#follow(abs);
    const loaded = await this.#load(abs);
    if (loaded) return { bytes: loaded.bytes, sha256: loaded.sha256, contentType: loaded.contentType, etag: loaded.etag };
    if (await this.#isDir(abs)) throw fsError("EISDIR", "readFile", path);
    throw fsError("ENOENT", "readFile", path);
  }

  /** Read a version from a trusted listing. A cold worker skips a version that no longer exists. */
  async readListedFile(path: string, etag?: string): Promise<Uint8Array | null> {
    if (etag) {
      const abs = this.#check(path, "readFile");
      const key = this.#key(abs);
      const cached = cachedObject(key, etag);
      if (cached) {
        if (cached.bytes.byteLength > this.#limits.maxBytes) throw new Error("file_too_large");
        return cached.bytes;
      }
      await this.#follow(abs);
      let got: { bytes: Uint8Array; meta: ObjectMeta } | null;
      try {
        got = await this.#objects.get(key, undefined, etag, this.#limits.maxBytes);
      } catch (error) {
        if (error instanceof ObjectTooLargeError) throw new Error("file_too_large");
        throw error;
      }
      if (!got || got.meta.etag !== etag) return null;
      if (got.bytes.byteLength > this.#limits.maxBytes) throw new Error("file_too_large");
      rememberObject(key, { etag: got.meta.etag, sha256: sha256Hex(got.bytes), contentType: got.meta.contentType, bytes: got.bytes });
      return got.bytes;
    }
    const actual = await this.readFileDigest(path);
    return actual.bytes;
  }

  async writeFile(path: string, content: FileContent, options?: WriteFileOptions | string): Promise<void> {
    const abs = this.#check(path, "writeFile");
    const target = await this.#resolveWriteTarget(abs);
    await this.#putFile(target, encodeContent(content, encodingOf(options)), { mode: FILE_MODE, keepMode: true });
  }

  async appendFile(path: string, content: FileContent, options?: WriteFileOptions | string): Promise<void> {
    const abs = this.#check(path, "appendFile");
    const extra = encodeContent(content, encodingOf(options));
    for (let attempt = 0; attempt < 8; attempt++) {
      const target = await this.#resolveWriteTarget(abs);
      const current = await this.#load(target);
      const next = current ? concatBytes(current.bytes, extra) : extra;
      const result = await this.#putFile(target, next, {
        mode: FILE_MODE,
        keepMode: true,
        expected: { id: current ? current.etag : null, sha256: current ? current.sha256 : null },
      });
      if (result.status === "written") return;
    }
    throw new Error("append_conflict");
  }

  async exists(path: string): Promise<boolean> {
    validatePath(path, "exists");
    try {
      const abs = this.#check(path, "exists");
      await this.#follow(abs);
      return (await this.#kindOf(abs)) !== null;
    } catch (error) {
      if (error instanceof Error && /^(ENOENT|ENOTDIR|ELOOP)/.test(error.message)) return false;
      throw error;
    }
  }

  async stat(path: string) {
    const abs = this.#check(path, "stat");
    await this.#follow(abs);
    return this.#statAt(abs);
  }

  async lstat(path: string) {
    return this.#statAt(this.#check(path, "lstat"));
  }

  async mkdir(path: string, options?: MkdirOptions): Promise<void> {
    const abs = this.#check(path, "mkdir");
    if (abs === "/") {
      if (options?.recursive) return;
      throw fsError("EEXIST", "mkdir", path);
    }
    if (!options?.recursive) return this.#ensureDir(abs, false);
    let current = "";
    for (const part of toRel(abs).split("/")) {
      current = `${current}/${part}`;
      await this.#ensureDir(current, true);
    }
  }

  async createExclusive(path: string, options: CreateExclusiveOptions): Promise<void> {
    const abs = this.#check(path, "createExclusive");
    await this.#follow(dirname(abs));
    if ((await this.#kindOf(dirname(abs), "dir")) !== "dir") throw fsError("ENOENT", "createExclusive", path);
    if ((await this.#kindOf(abs)) !== null) throw fsError("EEXIST", "createExclusive", path);
    if (options.directory) return this.#ensureDir(abs, false, options.mode & 0o777);
    await this.#putFile(abs, new Uint8Array(), { mode: options.mode & 0o777, keepMode: false, exclusive: true });
  }

  async readdir(path: string): Promise<string[]> {
    return (await this.readdirWithFileTypes(path)).map((entry) => entry.name);
  }

  async readdirWithFileTypes(path: string) {
    const children = await this.#children(path);
    return children.map((child) => ({
      name: child.name,
      isFile: child.kind === "file",
      isDirectory: child.kind === "dir",
      isSymbolicLink: false,
    }));
  }

  async rm(path: string, options?: RmOptions): Promise<void> {
    const abs = this.#check(path, "rm");
    if (abs === "/") throw fsError("EPERM", "rm", path);
    const head = await this.#head(abs);
    if (head) {
      await this.#objects.delete(head.key);
      this.#heads.delete(abs);
      this.#count(-head.size, -1);
      return;
    }
    if (!(await this.#isDir(abs))) {
      if (options?.force) return;
      throw fsError("ENOENT", "rm", path);
    }
    const tree = await this.#tree(abs, "rm");
    const marker = this.#dirKey(abs);
    if (!options?.recursive && tree.some((item) => item.key !== marker)) throw fsError("ENOTEMPTY", "rm", path);
    await this.#objects.deleteMany(tree.map((item) => item.key));
    this.#forget(abs);
    this.#count(-sizeOf(tree), -tree.length);
  }

  async cp(src: string, dest: string, options?: CpOptions): Promise<void> {
    const srcAbs = this.#check(src, "cp");
    const destAbs = this.#check(dest, "cp");
    await this.#follow(srcAbs);
    const kind = await this.#kindOf(srcAbs);
    if (!kind) throw fsError("ENOENT", "cp", src);
    if (kind === "dir" && !options?.recursive) throw fsError("EISDIR", "cp", src);
    await this.#follow(dirname(destAbs));
    if ((await this.#kindOf(dirname(destAbs), "dir")) !== "dir") throw fsError("ENOENT", "cp", dest);
    if ((await this.#kindOf(destAbs)) !== null) throw fsError("EEXIST", "cp", dest);
    const items = kind === "file" ? await this.#single(srcAbs, "cp") : await this.#tree(srcAbs, "cp");
    await this.#room(sizeOf(items), items.length);
    const from = kind === "file" ? this.#key(srcAbs) : this.#dirKey(srcAbs);
    const to = kind === "file" ? this.#key(destAbs) : this.#dirKey(destAbs);
    await each(items, async (item) => {
      const result = await this.#objects.copy(item.key, this.#bounded(to + item.key.slice(from.length)));
      if (result.status !== "copied") throw fsError("ENOENT", "cp", src);
    });
    this.#created(destAbs, kind);
    this.#count(sizeOf(items), items.length);
  }

  async mv(src: string, dest: string): Promise<void> {
    return this.moveTo(this, src, dest);
  }

  /**
   * Moves `src` to `dest` in `target`, which is this scope or another one of the same organization.
   * Every object is copied first, each only if it is still the one that was listed, and the sources are deleted
   * after all copies succeeded. When a source changed meanwhile, the copies are removed and nothing moved (EAGAIN).
   */
  async moveTo(target: ObjectFileSystem, src: string, dest: string): Promise<void> {
    if (target.#scope.organizationId !== this.#scope.organizationId) throw new Error("mv_across_organizations");
    const srcAbs = this.#check(src, "mv");
    const destAbs = target.#check(dest, "mv");
    if (srcAbs === "/") throw fsError("EPERM", "mv", src);
    const srcKind = await this.#kindOf(srcAbs);
    if (!srcKind) throw fsError("ENOENT", "mv", src);
    await target.#follow(dirname(destAbs));
    if ((await target.#kindOf(dirname(destAbs), "dir")) !== "dir") throw fsError("ENOENT", "mv", dest);
    let finalAbs = destAbs;
    let occupied = await target.#kindOf(finalAbs);
    if (occupied === "dir") {
      finalAbs = joinPath(finalAbs, baseName(srcAbs));
      target.#check(finalAbs, "mv");
      occupied = await target.#kindOf(finalAbs);
    }
    const same = target === this || target.#prefix === this.#prefix;
    if (same && srcAbs === finalAbs) return;
    // A directory cannot move below itself.
    if (same && isWithin(srcAbs, finalAbs)) throw fsError("EINVAL", "mv", dest);
    // A directory is never replaced, and a file is replaced only by a file.
    if (occupied === "dir" || (occupied === "file" && srcKind === "dir")) throw fsError("EEXIST", "mv", dest);

    const items = srcKind === "file" ? await this.#single(srcAbs, "mv") : await this.#tree(srcAbs, "mv");
    const replaced = occupied === "file" ? await target.#head(finalAbs) : null;
    if (!same) await target.#room(sizeOf(items) - (replaced?.size ?? 0), items.length - (replaced ? 1 : 0));
    const from = srcKind === "file" ? this.#key(srcAbs) : this.#dirKey(srcAbs);
    const to = srcKind === "file" ? target.#key(finalAbs) : target.#dirKey(finalAbs);
    const moved = items.map((item) => ({ item, key: target.#bounded(to + item.key.slice(from.length)) }));
    const copied: string[] = [];
    try {
      await each(moved, async ({ item, key }) => {
        const result = await this.#objects.copy(item.key, key, { ifSourceMatch: item.etag });
        if (result.status !== "copied") throw new Error("source_changed");
        copied.push(key);
      });
    } catch (error) {
      // The replaced file, if any, was overwritten by a copy and cannot be put back.
      await target.#objects.deleteMany(copied).catch(() => undefined);
      if (error instanceof Error && error.message === "source_changed") {
        throw new Error(`EAGAIN: '${src}' changed while it was being moved to '${dest}'; nothing was moved, run mv again`);
      }
      throw error;
    }
    if (srcKind === "dir") {
      // A file added to the directory meanwhile was not copied. Deleting only what was listed would split the
      // directory in two, so the move is undone instead.
      const now = await this.#tree(srcAbs, "mv");
      if (now.length !== items.length || now.some((item, index) => item.key !== items[index]!.key || item.etag !== items[index]!.etag)) {
        await target.#objects.deleteMany(copied).catch(() => undefined);
        throw new Error(`EAGAIN: '${src}' changed while it was being moved to '${dest}'; nothing was moved, run mv again`);
      }
    }
    await this.#objects.deleteMany(items.map((item) => item.key));
    this.#forget(srcAbs);
    target.#created(finalAbs, srcKind);
    this.#count(-sizeOf(items), -items.length);
    target.#count(sizeOf(items) - (replaced?.size ?? 0), items.length - (replaced ? 1 : 0));
  }

  /**
   * What the file tools need to know about a path, or null when nothing is there.
   * `id` is the token `putBytes` takes as `expected.id`. The digest is computed from the bytes that `id` names
   * (see `#load`), so describing a file reads it, through the cache.
   */
  async describeFile(path: string): Promise<WorkspaceNode | null> {
    const abs = this.#check(path, "stat");
    try {
      await this.#follow(abs);
    } catch (error) {
      if (error instanceof Error && /^(ENOENT|ENOTDIR|ELOOP)/.test(error.message)) return null;
      throw error;
    }
    const head = await this.#head(abs);
    if (head) {
      const loaded = await this.#load(abs);
      // Removed between the two requests.
      if (!loaded) return null;
      return {
        id: loaded.etag,
        abs,
        rel: toRel(abs),
        kind: "file",
        size: loaded.bytes.byteLength,
        sha256: loaded.sha256,
        contentType: loaded.contentType,
        mtime: mtimeOf(head),
      };
    }
    if (!(await this.#isDir(abs))) return null;
    return { id: null, abs, rel: toRel(abs), kind: "dir", size: 0, sha256: null, contentType: DIR_CONTENT_TYPE, mtime: null };
  }

  /** One level. A directory has size 0 and no time of its own. */
  async listChildEntries(path: string): Promise<WorkspaceChild[]> {
    const children = await this.#children(path);
    // A listing gives the time of the last write. A time set with utimes is in the object's metadata, which costs
    // a request for each file, so a very large directory shows the time of the last write.
    const heads = new Map<string, ObjectMeta | null>();
    const files = children.filter((child) => child.kind === "file");
    if (files.length <= LS_HEAD_LIMIT) {
      await each(files, async (child) => {
        heads.set(child.name, await this.#objects.head(child.info!.key));
      });
    }
    return children.map((child) => {
      if (child.kind === "dir") return { name: child.name, type: "directory" as const, size: 0, updatedAt: null };
      const head = heads.get(child.name);
      return { name: child.name, type: "file" as const, size: child.info!.size, updatedAt: head ? mtimeOf(head) : child.info!.mtime };
    });
  }

  /**
   * The files under a relative prefix, for glob and grep. Empty means the whole scope. A prefix that ends with `/`
   * matches only below that directory, so `workspace` does not match `workspace-other`.
   * A listing knows neither content type nor digest: the type is a guess from the name, empty when unknown.
   */
  async listFilesUnder(prefix: string): Promise<WorkspaceFileRef[]> {
    const cleaned = prefix.replace(/^\/+/, "");
    const rows: WorkspaceFileRef[] = [];
    for await (const item of this.#objects.list(this.#prefix + cleaned)) {
      if (item.key.endsWith("/")) continue;
      const rel = item.key.slice(this.#prefix.length);
      if (cleaned && !cleaned.endsWith("/") && rel !== cleaned && !rel.startsWith(`${cleaned}/`)) continue;
      rows.push({ path: rel, size: item.size, contentType: typeFromName(rel), sha256: null, mtime: item.mtime, etag: item.etag });
      if (rows.length >= LIST_LIMIT) break;
    }
    return rows;
  }

  /**
   * Writes bytes. With `expected`, only when the file is still the one the caller described: `id` from
   * `describeFile`, or null when there must be no file. Otherwise it answers `stale` and writes nothing.
   */
  async putBytes(
    path: string,
    bytes: Uint8Array,
    options?: { expected?: { id: string | null; sha256: string | null }; contentType?: string },
  ): Promise<WriteOutcome> {
    const abs = this.#check(path, "writeFile");
    const target = await this.#resolveWriteTarget(abs);
    return this.#putFile(target, bytes, { mode: FILE_MODE, keepMode: true, expected: options?.expected, contentType: options?.contentType });
  }

  async chmod(path: string, mode: number): Promise<void> {
    const abs = this.#check(path, "chmod");
    await this.#follow(abs);
    const changed = await this.#setMetadata(abs, "chmod", path, { mode: String(mode & 0o777) });
    if (changed === "directory" && abs !== "/") {
      // The marker has no content, so writing it again is the whole change. It also makes an implied directory explicit.
      await this.#objects.put(this.#dirKey(abs), new Uint8Array(), { contentType: DIR_CONTENT_TYPE, metadata: { mode: String(mode & 0o777) } });
      this.#created(abs, "dir");
    }
  }

  async utimes(path: string, _atime: Date, mtime: Date): Promise<void> {
    const abs = this.#check(path, "utimes");
    await this.#follow(abs);
    await this.#setMetadata(abs, "utimes", path, { mtime: formatMtime(mtime) });
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    this.#check(linkPath, "symlink");
    throw fsError("EPERM", "symlink", linkPath);
  }

  async link(existingPath: string, _newPath: string): Promise<void> {
    this.#check(existingPath, "link");
    throw fsError("EPERM", "link", existingPath);
  }

  async readlink(path: string): Promise<string> {
    this.#check(path, "readlink");
    throw fsError("EPERM", "readlink", path);
  }

  async realpath(path: string): Promise<string> {
    const abs = this.#check(path, "realpath");
    await this.#follow(abs);
    if ((await this.#kindOf(abs)) === null) throw fsError("ENOENT", "realpath", path);
    return abs;
  }

  #check(path: string, op: string): string {
    validatePath(path, op);
    const abs = normalizePath(path);
    assertWorkspacePath(abs);
    return abs;
  }

  #bounded(key: string): string {
    if (Buffer.byteLength(key, "utf8") > MAX_KEY_BYTES) throw new Error("path_too_long");
    return key;
  }

  #key(abs: string): string {
    return this.#bounded(this.#prefix + toRel(abs));
  }

  /** The key of a directory's marker, which is also the prefix of everything in it. */
  #dirKey(abs: string): string {
    return abs === "/" ? this.#prefix : this.#bounded(`${this.#prefix}${toRel(abs)}/`);
  }

  /** Whether this instance found nothing at the path, or at a directory above it, a moment ago. */
  #knownAbsent(abs: string): boolean {
    const now = Date.now();
    for (let path = abs; path !== "/"; path = dirname(path)) {
      const until = this.#absent.get(path);
      if (until === undefined) continue;
      if (until > now) return true;
      this.#absent.delete(path);
    }
    return false;
  }

  /** The file at the path, or null. */
  async #head(abs: string): Promise<ObjectMeta | null> {
    if (abs === "/" || this.#dirs.has(abs) || this.#knownAbsent(abs)) return null;
    const cached = this.#heads.get(abs);
    if (cached && cached.until > Date.now()) return cached.meta;
    const meta = await this.#objects.head(this.#key(abs));
    if (meta) this.#heads.set(abs, { meta, until: Date.now() + HEAD_TTL_MS });
    else this.#heads.delete(abs);
    return meta;
  }

  /** A directory's own marker, which holds its mode. Null for a directory that exists only through its contents. */
  async #marker(abs: string): Promise<ObjectMeta | null> {
    const cached = this.#markers.get(abs);
    if (cached && cached.until > Date.now()) return cached.meta;
    const meta = await this.#objects.head(this.#dirKey(abs));
    this.#markers.set(abs, { meta, until: Date.now() + HEAD_TTL_MS });
    return meta;
  }

  /** Whether anything lies under the path: its own marker, or an object further down. */
  async #isDir(abs: string): Promise<boolean> {
    if (abs === "/" || this.#dirs.has(abs)) return true;
    if (this.#knownAbsent(abs)) return false;
    for await (const _ of this.#objects.list(this.#dirKey(abs), { limit: 1 })) {
      this.#dirs.add(abs);
      return true;
    }
    return false;
  }

  /** `first` says which kind is likelier, so the likelier case costs one request. */
  async #kindOf(abs: string, first: NodeKind = "file"): Promise<NodeKind | null> {
    if (abs === "/" || this.#dirs.has(abs)) return "dir";
    if (this.#knownAbsent(abs)) return null;
    const kind =
      first === "dir"
        ? (await this.#isDir(abs)) ? "dir" : (await this.#head(abs)) ? "file" : null
        : (await this.#head(abs)) ? "file" : (await this.#isDir(abs)) ? "dir" : null;
    if (kind === null) this.#absent.set(abs, Date.now() + ABSENT_TTL_MS);
    return kind;
  }

  /** Something now exists at the path: forget that it, and the directories above it, were absent. */
  #created(abs: string, kind: NodeKind): void {
    for (let path = abs; path !== "/"; path = dirname(path)) this.#absent.delete(path);
    this.#heads.delete(abs);
    this.#markers.delete(abs);
    if (kind === "dir") this.#dirs.add(abs);
  }

  /** Every directory above `abs` must be one. An object under the parent proves all of them at once. */
  async #follow(abs: string): Promise<void> {
    const parent = dirname(abs);
    if (parent === "/") return;
    if ((await this.#kindOf(parent, "dir")) !== "dir") throw fsError("ENOTDIR", "follow", abs);
  }

  /** A missing parent is ENOENT. Only something that is not a directory above the parent is ENOTDIR. */
  async #resolveWriteTarget(abs: string): Promise<string> {
    await this.#follow(dirname(abs));
    if ((await this.#kindOf(dirname(abs), "dir")) !== "dir") throw fsError("ENOENT", "writeFile", abs);
    return abs;
  }

  /**
   * The file's bytes, through the cache: an unchanged file costs a request without a body. Null when there is no file.
   * The digest is computed here, once per version, and never stored in the object's metadata: another writer, such
   * as an s3fs mount, replaces the bytes but carries the old metadata over, so a stored digest could name older bytes.
   */
  async #load(abs: string): Promise<{ bytes: Uint8Array; sha256: string; etag: string; contentType: string } | null> {
    if (abs === "/") return null;
    const key = this.#key(abs);
    const cached = cachedObject(key);
    let got: { bytes: Uint8Array; meta: ObjectMeta } | "unchanged" | null;
    try {
      got = cached
        ? await this.#objects.getUnlessMatch(key, cached.etag, this.#limits.maxBytes)
        : await this.#objects.get(key, undefined, undefined, this.#limits.maxBytes);
    } catch (error) {
      if (error instanceof ObjectTooLargeError) throw new Error("file_too_large");
      throw error;
    }
    if (got === null) return null;
    if (got === "unchanged") {
      if (cached!.bytes.byteLength > this.#limits.maxBytes) throw new Error("file_too_large");
      return { bytes: cached!.bytes, sha256: cached!.sha256, etag: cached!.etag, contentType: cached!.contentType };
    }
    if (got.bytes.byteLength > this.#limits.maxBytes) throw new Error("file_too_large");
    const sha256 = sha256Hex(got.bytes);
    rememberObject(key, { etag: got.meta.etag, sha256, contentType: got.meta.contentType, bytes: got.bytes });
    return { bytes: got.bytes, sha256, etag: got.meta.etag, contentType: got.meta.contentType };
  }

  async #statAt(abs: string) {
    const head = await this.#head(abs);
    if (head) {
      return {
        isFile: true,
        isDirectory: false,
        isSymbolicLink: false,
        mode: modeOf(head),
        size: head.size,
        mtime: mtimeOf(head),
        identity: head.key,
      };
    }
    if (!(await this.#isDir(abs))) throw fsError("ENOENT", "stat", abs);
    // A directory made with a mode of its own keeps it on its marker. One that exists only through its contents has none.
    const marker = abs === "/" ? null : await this.#marker(abs);
    return {
      isFile: false,
      isDirectory: true,
      isSymbolicLink: false,
      mode: marker ? modeOf(marker, DIR_MODE) : DIR_MODE,
      size: 0,
      mtime: marker?.mtime ?? new Date(0),
      identity: `dir:${abs}`,
    };
  }

  /** The entries of a directory, by name. A name that is both a file and a directory is listed as the directory. */
  async #children(path: string): Promise<Array<{ name: string; kind: NodeKind; info: ObjectInfo | null }>> {
    const abs = this.#check(path, "readdir");
    await this.#follow(abs);
    const kind = await this.#kindOf(abs, "dir");
    if (kind === null) throw fsError("ENOENT", "readdir", path);
    if (kind === "file") throw fsError("ENOTDIR", "readdir", path);
    const prefix = this.#dirKey(abs);
    const listing = await this.#objects.listDirectory(prefix);
    const entries = new Map<string, { name: string; kind: NodeKind; info: ObjectInfo | null }>();
    for (const item of listing.objects) {
      const name = item.key.slice(prefix.length);
      if (name) entries.set(name, { name, kind: "file", info: item });
    }
    for (const sub of listing.prefixes) {
      const name = sub.slice(prefix.length, -1);
      if (name) entries.set(name, { name, kind: "dir", info: null });
    }
    return [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async #single(abs: string, op: string): Promise<ObjectInfo[]> {
    const head = await this.#head(abs);
    if (!head) throw fsError("ENOENT", op, abs);
    return [head];
  }

  /** Everything in a directory, its marker included. */
  async #tree(abs: string, op: string): Promise<ObjectInfo[]> {
    const items: ObjectInfo[] = [];
    for await (const item of this.#objects.list(this.#dirKey(abs), { limit: TREE_LIMIT + 1 })) items.push(item);
    if (items.length > TREE_LIMIT) throw new Error(`directory_too_large: ${op} '${abs}' has more than ${TREE_LIMIT} entries`);
    return items;
  }

  async #ensureDir(abs: string, allowExisting: boolean, mode = DIR_MODE): Promise<void> {
    const kind = await this.#kindOf(abs, "dir");
    if (kind === "dir" && allowExisting) return;
    if (kind) throw fsError("EEXIST", "mkdir", abs);
    if ((await this.#kindOf(dirname(abs), "dir")) !== "dir") throw fsError("ENOENT", "mkdir", abs);
    await this.#room(0, 1);
    const result = await this.#objects.put(this.#dirKey(abs), new Uint8Array(), {
      contentType: DIR_CONTENT_TYPE,
      // Written even when it is the default: s3fs gives a marker without one 0750, which other users cannot enter.
      metadata: { mode: String(mode) },
      ifAbsent: true,
    });
    // Losing the race to another mkdir leaves the directory there all the same.
    if (result.status !== "written" && !allowExisting) throw fsError("EEXIST", "mkdir", abs);
    if (result.status === "written") this.#count(0, 1);
    this.#created(abs, "dir");
  }

  async #putFile(
    abs: string,
    bytes: Uint8Array,
    input: {
      mode: number;
      keepMode: boolean;
      exclusive?: boolean;
      expected?: { id: string | null; sha256: string | null };
      contentType?: string;
    },
  ): Promise<WriteOutcome> {
    if (bytes.byteLength > this.#limits.maxBytes) throw new Error("file_too_large");
    if ((await this.#kindOf(dirname(abs), "dir")) !== "dir") throw fsError("ENOENT", "writeFile", abs);
    const key = this.#key(abs);
    // A write that depends on what the caller read is compared with the store, not with what this instance
    // remembers: the caller's version may be newer than the remembered one.
    if (input.expected || input.exclusive) {
      this.#heads.delete(abs);
      this.#absent.delete(abs);
    }
    const current = await this.#head(abs);
    if (!current && (await this.#isDir(abs))) throw fsError("EISDIR", "writeFile", abs);
    if (input.expected && (current?.etag ?? null) !== input.expected.id) return { status: "stale" };
    if (current && input.exclusive) throw fsError("EEXIST", "createExclusive", abs);
    await this.#room(bytes.byteLength - (current?.size ?? 0), current ? 0 : 1);

    const digest = sha256Hex(bytes);
    const contentType = input.contentType || sniffContentType(bytes);
    const mode = input.keepMode && current ? modeOf(current) : input.mode;
    const result = await this.#objects.put(key, bytes, {
      contentType,
      metadata: { mode: String(mode) },
      // The condition repeats what was just read, so a writer in between is refused by the store itself.
      ...(input.expected || input.exclusive ? (current ? { ifMatch: current.etag } : { ifAbsent: true }) : {}),
    });
    if (result.status !== "written") {
      // What this instance believed about the file was out of date.
      this.#heads.delete(abs);
      if (input.expected) return { status: "stale" };
      throw fsError("EEXIST", "createExclusive", abs);
    }
    this.#created(abs, "file");
    this.#heads.set(abs, {
      meta: { key, size: bytes.byteLength, etag: result.etag, mtime: new Date(), contentType, metadata: { mode: String(mode) } },
      until: Date.now() + HEAD_TTL_MS,
    });
    rememberObject(key, { etag: result.etag, sha256: digest, contentType, bytes });
    this.#count(bytes.byteLength - (current?.size ?? 0), current ? 0 : 1);
    return { status: "written", sha256: digest, size: bytes.byteLength, contentType, etag: result.etag };
  }

  /** Changes a file's metadata without sending its bytes again. Answers "directory" when the path is one. */
  async #setMetadata(abs: string, op: string, path: string, change: Record<string, string>): Promise<"file" | "directory"> {
    const head = await this.#head(abs);
    if (!head) {
      if (await this.#isDir(abs)) return "directory";
      throw fsError("ENOENT", op, path);
    }
    this.#heads.delete(abs);
    const result = await this.#objects.copy(head.key, head.key, {
      ifSourceMatch: head.etag,
      replace: { contentType: head.contentType, metadata: { ...head.metadata, ...change } },
    });
    if (result.status === "missing") throw fsError("ENOENT", op, path);
    if (result.status !== "copied") throw new Error(`EAGAIN: '${path}' changed during ${op}; run it again`);
    return "file";
  }

  /** Refuses a write that would take the scope past its size or its number of entries. */
  async #room(deltaBytes: number, addPaths: number): Promise<void> {
    if (deltaBytes <= 0 && addPaths <= 0) return;
    const usage = await this.#measure();
    if (addPaths > 0 && usage.paths + addPaths > this.#limits.maxPaths) throw new Error("path_limit_exceeded");
    if (deltaBytes > 0 && usage.bytes + deltaBytes > this.#limits.quotaScope) throw new Error("scope_quota_exceeded");
  }

  async #measure(): Promise<{ bytes: number; paths: number }> {
    if (this.#usage && Date.now() - this.#usage.at < USAGE_TTL_MS) return this.#usage;
    let bytes = 0;
    let paths = 0;
    for await (const item of this.#objects.list(this.#prefix)) {
      bytes += item.size;
      paths += 1;
    }
    this.#usage = { bytes, paths, at: Date.now() };
    return this.#usage;
  }

  /** Keeps the measured size in step with this instance's own writes. */
  #count(deltaBytes: number, deltaPaths: number): void {
    if (!this.#usage) return;
    this.#usage.bytes = Math.max(0, this.#usage.bytes + deltaBytes);
    this.#usage.paths = Math.max(0, this.#usage.paths + deltaPaths);
  }

  /** The path and everything under it were removed or moved away. */
  #forget(abs: string): void {
    for (const dir of this.#dirs) {
      if (isWithin(abs, dir)) this.#dirs.delete(dir);
    }
    for (const file of this.#heads.keys()) {
      if (isWithin(abs, file)) this.#heads.delete(file);
    }
    for (const dir of this.#markers.keys()) {
      if (isWithin(abs, dir)) this.#markers.delete(dir);
    }
  }
}

/**
 * The permission bits of the decimal `mode`. s3fs also stores the file type there (33188 for a 0644 file), which is
 * dropped here; s3fs reads Waka's bare permission bits as a file, or as a directory for a directory marker.
 */
function modeOf(head: ObjectMeta, fallback = FILE_MODE): number {
  const mode = Number(head.metadata.mode);
  return head.metadata.mode !== undefined && Number.isInteger(mode) && mode >= 0 ? mode & 0o777 : fallback;
}

/** A time set with utimes or by an s3fs mount, otherwise the time of the last write. */
function mtimeOf(head: ObjectMeta): Date {
  return parseMtime(head.metadata.mtime) ?? head.mtime;
}

/**
 * The time as s3fs stores it in `mtime`: whole seconds since the epoch (`%ld`), or the seconds, a dot and nine digits
 * of nanoseconds (`%ld.%09ld`). A Date keeps milliseconds.
 */
function formatMtime(time: Date): string {
  const ms = time.getTime();
  const seconds = Math.floor(ms / 1000);
  const nanos = (ms - seconds * 1000) * 1_000_000;
  return nanos === 0 ? String(seconds) : `${seconds}.${String(nanos).padStart(9, "0")}`;
}

/**
 * Reads `formatMtime`'s format as s3fs does: the digits after the dot are nanoseconds added to the seconds, so
 * `-2.500000000` is a second and a half before the epoch. Fewer than nine digits are read as a decimal fraction.
 * Anything else, such as s3fs's `UTIME_OMIT`, is no time.
 */
function parseMtime(value: string | undefined): Date | null {
  const match = value === undefined ? null : /^(-?\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const nanos = match[2] ? Number(match[2].slice(0, 9).padEnd(9, "0")) : 0;
  const ms = Number(match[1]) * 1000 + Math.floor(nanos / 1_000_000);
  // A Date holds at most 8.64e15 milliseconds either side of the epoch.
  return Math.abs(ms) <= 8.64e15 ? new Date(ms) : null;
}

function sizeOf(items: ObjectInfo[]): number {
  return items.reduce((sum, item) => sum + item.size, 0);
}

/** Runs `work` over the items, a bounded number at a time. The first failure stops the rest from starting. */
async function each<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const item = items[next++]!;
      try {
        await work(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(FAN_OUT, items.length) }, worker));
  const rejected = results.find((result) => result.status === "rejected");
  if (rejected && rejected.status === "rejected") throw rejected.reason;
}

const BINARY_EXTENSIONS: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
  zip: "application/zip",
  xlsx: "application/zip",
  docx: "application/zip",
  pptx: "application/zip",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  wav: "audio/wav",
  amr: "audio/amr",
  silk: "audio/silk",
};

/** A content type for the kinds of file that are never text, from the name alone. Empty for the rest. */
function typeFromName(rel: string): string {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? (BINARY_EXTENSIONS[name.slice(dot + 1).toLowerCase()] ?? "") : "";
}

function encodingOf(options?: { encoding?: string | null } | string): string {
  if (!options) return "utf8";
  if (typeof options === "string") return options;
  return options.encoding ?? "utf8";
}

function encodeContent(content: FileContent, encoding: string): Uint8Array {
  if (content instanceof Uint8Array) return content;
  if (encoding === "base64") return Buffer.from(content, "base64");
  if (encoding === "hex") return Buffer.from(content, "hex");
  if (encoding === "ascii" || encoding === "latin1" || encoding === "binary") return Buffer.from(content, "latin1");
  return Buffer.from(content, "utf8");
}

function decodeBytes(bytes: Uint8Array, encoding: string): string {
  const buf = Buffer.from(bytes);
  if (encoding === "base64") return buf.toString("base64");
  if (encoding === "hex") return buf.toString("hex");
  if (encoding === "ascii" || encoding === "latin1" || encoding === "binary") return buf.toString("latin1");
  return buf.toString("utf8");
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.byteLength + right.byteLength);
  out.set(left, 0);
  out.set(right, left.byteLength);
  return out;
}
