import { DOC_SOURCE_MAX_BYTES, type DocAsset, type DocDataSource } from "@waka/db";
import { isUtf8 } from "node:buffer";
import { buffer } from "node:stream/consumers";
import { gzipSync, gunzipSync } from "node:zlib";
import { extract, pack } from "tar-stream";
import starter from "../generated/site-starter.json";
import { SiteError } from "./site-hosting";

const LIVE_DATA_CALL = /\bliveData\s*(?:<[^>()]*>)?\s*\(\s*(["'`])([^"'`\\$]{1,100})\1/g;

/** Literal liveData("name") calls across Site source files (excluding the protected starter itself). */
function siteLiveDataNames(files: readonly DocAsset[]) {
  const names = new Set<string>();
  for (const { path, bytes } of files) {
    if (!/\.(?:tsx?|mjs|cjs)$/.test(path) || Object.hasOwn(starter, path)) continue;
    const code = Buffer.from(bytes).toString("utf8");
    for (const match of code.matchAll(LIVE_DATA_CALL)) names.add(match[2]!);
  }
  return [...names];
}

export function requireSiteLiveDataNames(files: readonly DocAsset[], sources: readonly Pick<DocDataSource, "name">[]) {
  const unknown = siteLiveDataNames(files).filter(name => !sources.some(source => source.name === name));
  if (unknown.length) {
    throw new SiteError(`The Site calls liveData() for ${unknown.map(name => JSON.stringify(name)).join(", ")}, which is not configured on this Site. Use publish_site with data to add or change live data sources, or remove the liveData() call.`);
  }
}

const MAX_BYTES = 12 * 1024 * 1024;
const editable = /^(?:app|lib|components)\/(?:[\w()[\]-]+\/)*[\w-]+\.(?:tsx?|css|json)$/;
const migration = /^migrations\/(?!00[01]_)[0-9]{3}_[a-zA-Z0-9_-]+\.sql$/;
const image = /^public\/(?:[\w-]+\/)*[\w-]+\.(png|jpe?g|webp|gif)$/i;
/** Starter files that a Site may change. Waka only adds them when they are missing. */
const customizable = new Set(["app/brand.css", "app/language.json"]);
/** Whether Waka puts its own copy of a starter file in place of the submitted one. */
const replaced = (path: string) => Object.hasOwn(starter, path) && !customizable.has(path);

export function siteFiles(input: DocAsset[]) {
  const files = new Map<string, Uint8Array>();
  let size = 0;
  for (const item of input) {
    const { path, bytes } = item;
    if (files.has(path) || "linkname" in item || ("type" in item && item.type !== "file") || path.length > 240 ||
        path.split("/").includes("node_modules") || (!Object.hasOwn(starter, path) &&
        (!editable.test(path) && !migration.test(path) && !image.test(path) || /^app\/(api|sign-in)\/|\/route\.tsx?$/.test(path)))) {
      throw new SiteError(`Invalid Site file: ${path}. Use pages, components, server actions, migrations or small public images only.`);
    }
    if (image.test(path)) {
      const head = Buffer.from(bytes.subarray(0, 12)).toString("hex");
      if (bytes.length > 512 * 1024 || !/^(?:89504e470d0a1a0a|ffd8ff|47494638|52494646.{8}57454250)/.test(head))
        throw new SiteError(`Invalid image: ${path} (512 KiB maximum).`);
    } else if (!replaced(path) && (!isUtf8(bytes) || bytes.includes(0))) throw new SiteError(`Expected UTF-8 source: ${path}`);
    size += bytes.length;
    files.set(path, bytes);
  }
  for (const [path, content] of Object.entries(starter)) {
    if (replaced(path) || !files.has(path)) files.set(path, Buffer.from(content, "base64"));
  }
  if (!files.has("app/page.tsx")) throw new SiteError("Add app/page.tsx.");
  if (size > MAX_BYTES || files.size > 400) throw new SiteError("Limit the Site to 400 files and 12 MiB before compression.");
  return [...files.keys()].sort().map(path => {
    const bytes = files.get(path)!;
    if (/\.tsx?$/.test(path) && !path.startsWith("app/sign-in/")) {
      // query() enforces the signed-in identity. This catches pages and actions that show or do something without it.
      // Quotes end at the line, so apostrophes in page text do not hide the code between them.
      let guarded = /^app\/(?:.*\/)?page\.tsx?$/.test(path);
      const code = Buffer.from(bytes).toString().replace(
        /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:[^"\\\r\n]|\\[\s\S])*"|'(?:[^'\\\r\n]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`/g,
        token => {
          if (token === '"use server"' || token === "'use server'") guarded = true;
          return " ";
        },
      );
      if (guarded &&
          !/\b(?:requireMember|requireTeam)\s*\(/.test(code))
        throw new SiteError(`${path}: call await requireMember() or await requireTeam() first.`);
    }
    return { path, bytes };
  });
}

export async function packSite(files: DocAsset[]) {
  const stream = pack();
  const bytes = buffer(stream);
  for (const file of files) stream.entry({ name: file.path, mtime: new Date(0) }, Buffer.from(file.bytes));
  stream.finalize();
  const source = gzipSync(await bytes);
  if (source.length > DOC_SOURCE_MAX_BYTES) throw new SiteError("Packed Site source exceeds 2 MiB.");
  return source;
}

export async function unpackSite(source: Uint8Array) {
  const archive = extract();
  archive.end(gunzipSync(source, { maxOutputLength: MAX_BYTES + 1024 * 1024 }));
  const files: DocAsset[] = [];
  for await (const entry of archive) {
    if (entry.header.type !== "file" || files.length >= 400) throw new SiteError("Invalid Site source archive.");
    files.push({ path: entry.header.name, bytes: await buffer(entry) });
  }
  return siteFiles(files);
}
