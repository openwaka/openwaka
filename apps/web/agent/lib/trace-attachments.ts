/** Message parts and tool results that carry a file. Their bytes are base64 text by the time a span is exported. */
const FILE_TYPES = new Set(["blob", "file", "file-data", "image-data"]);
const filePart = /"type":"(?:blob|file|file-data|image-data)"/;
const dataUrl = /(data:[\w.+-]+\/[\w.+-]+(?:;[\w.+-]+=[\w.+-]+)*;base64,)([\w+/-]+={0,2})/g;
// Bytes in any other shape, such as a tool's own JSON field. Words, links and IDs do not run this long.
// Some APIs, such as Gmail, use the URL-safe alphabet with "-" and "_".
const longBase64 = /[\w+/-]{1024,}={0,2}/g;

function placeholder(base64: string) {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return `[attachment, ${Math.floor(base64.length * 3 / 4) - padding} bytes]`;
}

const isBase64 = (value: string) => value.length > 0 && /^[\w+/-]+={0,2}$/.test(value);

function stripFileParts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripFileParts);
  if (!value || typeof value !== "object") return value;
  const { type } = value as { type?: unknown };
  const isFile = typeof type === "string" && FILE_TYPES.has(type);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (!isFile || (key !== "content" && key !== "data")) return [key, stripFileParts(item)];
    if (typeof item === "string") return [key, isBase64(item) ? placeholder(item) : item];
    // Tool results can nest the bytes: { type: "file", data: { type: "data", data: "<base64>" } }.
    const nested = item as { type?: unknown; data?: unknown } | null;
    if (nested?.type === "data" && typeof nested.data === "string" && isBase64(nested.data)) {
      return [key, { ...nested, data: placeholder(nested.data) }];
    }
    return [key, stripFileParts(item)];
  }));
}

/** Replace attachment bytes in exported trace text with their size. Text, links and file types stay. */
export function stripTraceAttachments(text: string): string {
  let clean = text;
  if (filePart.test(text)) {
    try { clean = JSON.stringify(stripFileParts(JSON.parse(text))); } catch { /* Not JSON. The patterns below still apply. */ }
  }
  return clean
    .replace(dataUrl, (_match, _prefix: string, bytes: string) => placeholder(bytes))
    .replace(longBase64, placeholder);
}
