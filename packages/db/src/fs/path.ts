/** Normalize paths for the console’s object store. */

export const MAX_SEGMENT = 120;
const MAX_RELATIVE_PATH = 1024;

export function normalizePath(path: string): string {
  if (!path || path === "/") return "/";
  let normalized = path.endsWith("/") && path !== "/" ? path.slice(0, -1) : path;
  if (!normalized.startsWith("/")) normalized = `/${normalized}`;
  const parts = normalized.split("/").filter((part) => part && part !== ".");
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === "..") resolved.pop();
    else resolved.push(part.normalize("NFC"));
  }
  return `/${resolved.join("/")}` || "/";
}

export function validatePath(path: string, operation: string): void {
  if (path.includes("\0")) {
    throw new Error(`ENOENT: path contains null byte, ${operation} '${path}'`);
  }
}

export function dirname(path: string): string {
  const normalized = normalizePath(path);
  if (normalized === "/") return "/";
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash === 0 ? "/" : normalized.slice(0, lastSlash);
}

export function baseName(path: string): string {
  const normalized = normalizePath(path);
  if (normalized === "/") return "";
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

export function joinPath(parent: string, child: string): string {
  return parent === "/" ? `/${child}` : `${parent}/${child}`;
}

export function resolveVirtualPath(base: string, path: string): string {
  if (path.startsWith("/")) return normalizePath(path);
  const combined = base === "/" ? `/${path}` : `${base}/${path}`;
  return normalizePath(combined);
}

export function toRel(abs: string): string {
  const normalized = normalizePath(abs);
  return normalized === "/" ? "" : normalized.slice(1);
}

export function assertWorkspacePath(abs: string): void {
  const rel = toRel(abs);
  if (rel.length > MAX_RELATIVE_PATH) throw new Error("path_too_long");
  if (!rel) return;
  for (const segment of rel.split("/")) {
    if (!segment || segment === "." || segment === "..") throw new Error("path_invalid");
    if (segment.length > MAX_SEGMENT) throw new Error("path_segment_too_long");
  }
}

/** Keep the errno prefix for console file handling. */
const FS_ERROR_HINT: Record<string, string> = {
  ENOENT: "no such file or directory",
  EISDIR: "is a directory",
  ENOTDIR: "not a directory",
  EEXIST: "already exists",
  EPERM: "permission denied",
  EACCES: "permission denied",
  ENOTEMPTY: "directory not empty",
  EROFS: "read-only file system",
};

export function fsError(code: string, op: string, path: string): Error {
  const hint = FS_ERROR_HINT[code];
  return new Error(hint ? `${code}: ${hint}, ${op} '${path}'` : `${code}: ${op} '${path}'`);
}

export function isWithin(parentAbs: string, candidateAbs: string): boolean {
  const parent = normalizePath(parentAbs);
  const candidate = normalizePath(candidateAbs);
  return candidate === parent || candidate.startsWith(`${parent}/`);
}
