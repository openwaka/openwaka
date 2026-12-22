/**
 * The Doc reader's path, optionally pinned to a version: `/p/{docId}` or `/p/{docId}?version=3`. Readers moved here from
 * `/docs/{docId}` so `/docs` can hold the product documentation; next.config.ts redirects the old links.
 */
export function docReaderPath(docId: string, version?: number | string | null): string {
  return `/p/${encodeURIComponent(docId)}${version ? `?version=${encodeURIComponent(String(version))}` : ""}`;
}
