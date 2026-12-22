import { posix } from "node:path";
import { crc32, inflateSync } from "node:zlib";
import { listZipEntries, readZipEntry } from "../../../../packages/db/src/zip";

export function bytesOf(value: Uint8Array | ArrayBuffer) {
  return Buffer.from(value instanceof ArrayBuffer ? new Uint8Array(value) : value);
}

export function csv(bytes: Uint8Array) {
  const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += c; i++; }
      else { quoted = false; closed = true; }
    } else if (c === "," || c === "\n" || c === "\r") {
      row.push(cell);
      cell = "";
      closed = false;
      if (c !== ",") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        rows.push(row);
        row = [];
      }
    } else if (closed || c === '"' && cell) throw new Error("Invalid quoted cell");
    else if (c === '"') quoted = true;
    else cell += c;
  }
  if (quoted) throw new Error("Unterminated CSV field");
  if (row.length || cell || closed) rows.push([...row, cell]);
  if (!rows.length || rows.some(r => r.length !== rows[0].length)) throw new Error("Invalid CSV shape");
  return rows;
}

export function pngSize(bytes: Uint8Array) {
  const b = bytesOf(bytes);
  if (b.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("Bad PNG signature");
  const data: Buffer[] = [];
  let width = 0, height = 0, stride = 0;
  for (let p = 8; p + 12 <= b.length;) {
    const n = b.readUInt32BE(p), end = p + n + 8;
    if (end + 4 > b.length || crc32(b.subarray(p + 4, end)) !== b.readUInt32BE(end)) throw new Error("Bad PNG chunk");
    const name = b.toString("ascii", p + 4, p + 8);
    if (p === 8 && name === "IHDR" && n === 13) {
      width = b.readUInt32BE(p + 8);
      height = b.readUInt32BE(p + 12);
      const channels = [1, 0, 3, 1, 2, 0, 4][b[p + 17]], depth = b[p + 16];
      if (!channels || ![1, 2, 4, 8, 16].includes(depth) || b[p + 18] || b[p + 19] || b[p + 20])
        throw new Error("Expected a non-interlaced PNG");
      stride = 1 + Math.ceil(width * channels * depth / 8);
    } else if (name === "IDAT") data.push(b.subarray(p + 8, end));
    else if (name === "IEND" && !n && end + 4 === b.length && width && height) {
      const raw = inflateSync(Buffer.concat(data), { maxOutputLength: 64 * 1024 ** 2 });
      if (raw.length !== height * stride) throw new Error("Bad PNG dimensions");
      for (let i = 0; i < raw.length; i += stride) if (raw[i] > 4) throw new Error("Bad PNG filter");
      return { width, height };
    }
    p = end + 4;
  }
  throw new Error("Incomplete PNG");
}

export function archive(bytes: Uint8Array) {
  const entries = new Map<string, { bytes: Buffer; executable: boolean }>();
  let remaining = 64 * 1024 ** 2;
  for (const entry of listZipEntries(bytes)) {
    if (entry.directory) continue;
    if (entry.encrypted || entry.symlink || entries.has(entry.path) || (remaining -= entry.size) < 0)
      throw new Error("Unsafe or duplicate ZIP entry");
    const data = bytesOf(readZipEntry(bytes, entry));
    const local = bytesOf(bytes.subarray(entry.localOffset, entry.localOffset + 30));
    if (!(local.readUInt16LE(6) & 8) && local.readUInt32LE(14) !== crc32(data)) throw new Error("Bad ZIP checksum");
    entries.set(entry.path, { bytes: data, executable: entry.executable });
  }
  return entries;
}

// Only follow the workbook/presentation order. Orphaned sheets, notes and thumbnails are not evidence.
export function office(bytes: Uint8Array, kind: "xlsx" | "pptx") {
  const zip = archive(bytes);
  function xml(path: string, root: string) {
    const item = zip.get(path);
    if (!item) throw new Error("Missing Office part " + path);
    const source = new TextDecoder("utf8", { fatal: true }).decode(item.bytes);
    if (!new RegExp("<(?:\\w+:)?" + root + "\\b[^>]*>[\\s\\S]*</(?:\\w+:)?" + root + ">\\s*$").test(source))
      throw new Error("Incomplete " + root);
    return source;
  }
  const book = kind === "xlsx", base = book ? "xl" : "ppt", root = book ? "workbook" : "presentation";
  const main = xml(base + "/" + root + ".xml", root);
  const rels = xml(base + "/_rels/" + root + ".xml.rels", "Relationships");
  const attr = (tag: string, key: string) => new RegExp("\\s" + key + "=[\"']([^\"']+)[\"']").exec(tag)?.[1];
  const parts = new Map<string, string>();
  for (const [tag] of rels.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
    const target = attr(tag, "Target"), id = attr(tag, "Id");
    if (!target || !id || attr(tag, "TargetMode") === "External") continue;
    if (parts.has(id)) throw new Error("Duplicate relationship");
    parts.set(id, posix.resolve("/", base, target).slice(1));
  }
  const text = (s: string) => Array.from(s.matchAll(/<(?:\w+:)?t\b[^>]*>([^<]*)<\/(?:\w+:)?t>/g), m => m[1]).join("")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const strings = zip.has("xl/sharedStrings.xml") ? Array.from(xml("xl/sharedStrings.xml", "sst")
    .matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g), m => text(m[1])) : [];
  const refs = Array.from(main.matchAll(book ? /<(?:\w+:)?sheet\b[^>]*>/g : /<(?:\w+:)?sldId\b[^>]*>/g));
  if (!refs.length) throw new Error("Empty Office package");
  return refs.map(([tag]) => {
    const path = parts.get(attr(tag, "r:id") ?? "");
    if (!path || !path.startsWith(book ? "xl/worksheets/" : "ppt/slides/")) throw new Error("Invalid Office relationship");
    const body = xml(path, book ? "worksheet" : "sld");
    if (!book) return { path, paragraphs: Array.from(body.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g), m => text(m[1])) };
    const rows = Array.from(body.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g), row =>
      Array.from((row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g), ([, props, content = ""]) => {
        const v = /<v>([^<]+)<\/v>/.exec(content)?.[1];
        const value = attr(props, "t") === "s" ? strings[Number(v)] : v ?? text(content);
        if (value === undefined) throw new Error("Missing shared string");
        return { ref: attr(props, "r"), value };
      }));
    return { path, name: attr(tag, "name"), rows };
  });
}
