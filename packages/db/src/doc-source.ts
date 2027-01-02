import { createHash } from "node:crypto";

export type DocSourceFormat = "markdown" | "html" | "app";

export function siteName(docId: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,51}$/.test(docId)) throw new Error("Invalid Site ID");
  return `waka-site-${docId}`;
}
export const legacySiteUrl = (docId: string) => `https://${siteName(docId)}.vercel.app`;

function siteDomain(domain: string | undefined, setting = "WAKA_SITES_DOMAIN") {
  const host = domain?.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return undefined;
  if (host.length > 227 || !host.includes(".") || !/[a-z]$/.test(host) ||
      /(?:^|\.)(?:localhost|vercel\.app)$/.test(host) ||
      host.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error(`${setting} must be a bare DNS name.`);
  }
  return host;
}

/** Current suffix first, followed by the optional redirect-only suffix. */
export function siteDomains(env: Record<string, string | undefined> = process.env) {
  const current = siteDomain(env.WAKA_SITES_DOMAIN);
  if (!current) return [];
  const previous = siteDomain(env.WAKA_SITES_PREVIOUS_DOMAIN, "WAKA_SITES_PREVIOUS_DOMAIN");
  return previous && previous !== current ? [current, previous] : [current];
}

export function siteUrl(docId: string, domain = process.env.WAKA_SITES_DOMAIN) {
  const host = siteDomain(domain);
  if (!host) return legacySiteUrl(docId);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(docId)) throw new Error("Invalid Site UUID");
  // Encode all 128 bits. Fixed width also keeps short reserved labels out of the namespace.
  const label = BigInt("0x" + docId.replaceAll("-", "")).toString(36).padStart(25, "0");
  return `https://${label}.${host}`;
}
export function sitePreviewName(docId: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,51}$/.test(docId)) throw new Error("Invalid Site ID");
  return `waka-prev-${docId}`;
}
export const sitePreviewUrl = (docId: string) => `https://${sitePreviewName(docId)}.vercel.app`;

export class DocError extends Error {
  constructor(public readonly code: "not_found" | "forbidden" | "invalid_doc" | "render_timeout" | "missing_file" | "version_conflict" | "visibility_conflict" | "unsupported_resources" | "data_confirmation_required" | "data_owner_required" | "browser_outdated" | "site_requires_sign_in" | "site_pdf_unsupported" | "site_data_unsupported" | "site_publish_required" | "site_removal_failed_retry") { super(code); }
}
export const DOC_MAX_BYTES = 20 * 1024 * 1024;
export const DOC_SOURCE_MAX_BYTES = 2 * 1024 * 1024;
export const DOC_ASSET_MAX_BYTES = 10 * 1024 * 1024;
export const DOC_MAX_ASSETS = 32;
export const DOC_ASSET_PATH = /^assets\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}\.(png|jpg|jpeg|webp)$/;
export const DOC_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const DOC_MAX_ATTACHMENTS = 16;
const DOC_ATTACHMENT_MAX_NAME_LENGTH = 120;
export const DOC_SNAPSHOT_SHA256 = /^[0-9a-f]{64}$/;

export function isHttpsDocImage(value: string): boolean {
  return /^https:\/\//i.test(value) && URL.canParse(value);
}

/**
 * Validates a downloadable attachment basename (no extension allowlist): allows safe Unicode filenames
 * (e.g. Chinese), spaces, and any extension or extensionless name, while rejecting path separators,
 * traversal (`..`), leading/trailing dots, leading/trailing whitespace, control characters, and unsafe
 * filesystem/header characters.
 */
export function isValidDocAttachmentName(name: string): boolean {
  if (!name || name.length > DOC_ATTACHMENT_MAX_NAME_LENGTH) return false;
  if (name.trim() !== name || name.startsWith(".") || name.endsWith(".") || name.includes("..")) return false;
  if (/[\u0000-\u001f\u007f-\u009f/\\<>:"|?*]/.test(name)) return false;
  return true;
}

export function isValidDocAttachmentPath(path: string): boolean {
  if (!path.startsWith("attachments/")) return false;
  return isValidDocAttachmentName(path.slice("attachments/".length));
}

/** Downloaded-only file attachments preserve exact opaque raw bytes (including BOM/CRLF and binary formats). */
export function validateDocAttachmentBytes(bytes: Uint8Array): void {
  if (!bytes.byteLength || bytes.byteLength > DOC_ATTACHMENT_MAX_BYTES) throw new Error("invalid_doc_attachment");
}

export type DocAsset = { path: string; bytes: Uint8Array };
export type DocAttachment = { path: string; bytes: Uint8Array };
export type DocAttachmentMeta = { name: string; size: number };
export type DocAttachmentDigest = { name: string; size: number; sha256: string };

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Computes the versioned source fingerprint from source/assets bytes plus pre-hashed attachment digests. */
export function docSourceFingerprintFromDigests(source: Uint8Array, assets: DocAsset[], attachments: DocAttachmentDigest[] = []) {
  if (!source.byteLength || source.byteLength > DOC_SOURCE_MAX_BYTES || assets.length > DOC_MAX_ASSETS) throw new Error("invalid_doc_source");
  const names = new Set<string>();
  let size = 0;
  for (const asset of assets) {
    if (!DOC_ASSET_PATH.test(asset.path) || names.has(asset.path) || !asset.bytes.byteLength) throw new Error("invalid_doc_asset");
    names.add(asset.path); size += asset.bytes.byteLength;
  }
  if (size > DOC_ASSET_MAX_BYTES) throw new Error("invalid_doc_assets_size");
  if (attachments.length > DOC_MAX_ATTACHMENTS) throw new Error("invalid_doc_attachment");
  const attachmentNames = new Set<string>();
  let attachmentSize = 0;
  const normalized: { path: string; size: number; sha256: string }[] = [];
  for (const attachment of attachments) {
    if (!isValidDocAttachmentName(attachment.name) || !Number.isSafeInteger(attachment.size) || attachment.size <= 0 || !DOC_SNAPSHOT_SHA256.test(attachment.sha256)) {
      throw new Error("invalid_doc_attachment");
    }
    const key = attachment.name.toLowerCase();
    if (attachmentNames.has(key)) throw new Error("invalid_doc_attachment");
    attachmentNames.add(key);
    attachmentSize += attachment.size;
    normalized.push({ path: `attachments/${attachment.name}`, size: attachment.size, sha256: attachment.sha256 });
  }
  if (attachmentSize > DOC_ATTACHMENT_MAX_BYTES) throw new Error("invalid_doc_attachments_size");
  const sorted = [...assets].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (!normalized.length) {
    return digest(Buffer.from(JSON.stringify({ v: 1, md: [source.byteLength, digest(source)], assets: sorted.map(a => [a.path, a.bytes.byteLength, digest(a.bytes)]) })));
  }
  const sortedAttachments = [...normalized].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return digest(Buffer.from(JSON.stringify({
    v: 2,
    md: [source.byteLength, digest(source)],
    assets: sorted.map(a => [a.path, a.bytes.byteLength, digest(a.bytes)]),
    attachments: sortedAttachments.map(a => [a.path, a.size, a.sha256]),
  })));
}

/** Versioned, renderer-independent identity of the exact source, assets and optional file attachments. */
export function docSourceFingerprint(source: Uint8Array, assets: DocAsset[], attachments: DocAttachment[] = [], format: DocSourceFormat = "markdown") {
  const digests: DocAttachmentDigest[] = attachments.map(a => {
    if (!isValidDocAttachmentPath(a.path)) throw new Error("invalid_doc_attachment");
    validateDocAttachmentBytes(a.bytes);
    return { name: a.path.slice("attachments/".length), size: a.bytes.byteLength, sha256: digest(a.bytes) };
  });
  const fingerprint = docSourceFingerprintFromDigests(source, assets, digests);
  // Keep existing Markdown attachment URLs stable across upgrades.
  return format === "markdown" ? fingerprint : digest(Buffer.from(format + ":" + fingerprint));
}
