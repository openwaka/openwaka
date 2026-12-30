import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { DOC_SOURCE_MAX_BYTES } from "@waka/db";
import starter from "../generated/site-starter.json";
import { packSite, siteFiles, unpackSite } from "./site-source";

const files = starter as Record<string, string>;
const page = { path: "app/page.tsx", bytes: Buffer.from("await requireMember()") };
const text = (list: { path: string; bytes: Uint8Array }[], path: string) => Buffer.from(list.find(f => f.path === path)!.bytes).toString();
const repo = (path: string) => readFile(new URL("../../../../" + path, import.meta.url), "utf8");

test("a Site keeps its own app/brand.css while every other starter file is replaced", async () => {
  const bad = Object.keys(files).map(path => ({ path, bytes: Buffer.from("changed") }));
  const packed = await packSite(siteFiles([page, ...bad]));
  const published = await unpackSite(packed);
  for (const [path, content] of Object.entries(files)) {
    const bytes = Buffer.from(published.find(f => f.path === path)!.bytes);
    assert.equal(bytes.toString("base64"), path === "app/brand.css" ? Buffer.from("changed").toString("base64") : content, path);
  }
  for (const path of ["app/layout.tsx", "app/globals.css", "app/sign-in/form.tsx", "components/ui/button.tsx", "components/fonts/inter.woff2",
    "app/api/waka/open/route.ts", "lib/site-sso.ts", "lib/auth.ts", "lib/db.ts", "lib/member.ts", "lib/waka.ts", "package.json", "pnpm-lock.yaml", "proxy.ts"]) assert.ok(files[path], path);

  // A Site from before brand.css gets the default, which globals.css imports.
  assert.equal(text(siteFiles([page]), "app/brand.css"), Buffer.from(files["app/brand.css"]!, "base64").toString());
  assert.match(Buffer.from(files["app/globals.css"]!, "base64").toString(), /@import "\.\/brand\.css";\s*$/);
  assert.throws(() => siteFiles([page, { path: "app/brand.css", bytes: Buffer.from([0xff, 0xfe]) }]), /UTF-8/);
  assert.throws(() => siteFiles([page, { path: "components/fonts/other.woff2", bytes: Buffer.from("x") }]), /Invalid/);
  assert.ok(packed.length < DOC_SOURCE_MAX_BYTES / 4, `The packed starter takes ${packed.length} bytes and leaves too little room for a Site.`);
  assert.ok(published.length < 100, `The starter has ${published.length} files.`);
});

test("the Site starter matches the console's tokens and components", async () => {
  const root = (css: string) => Object.fromEntries([.../:root \{([\s\S]*?)\n\}/.exec(css)![1]!.matchAll(/^ {2}--([\w-]+): (.+);$/gm)].map(m => [m[1]!, m[2]!]));
  const console_ = root(await repo("apps/web/app/globals.css"));
  const site = root(await repo("site-starter/app/globals.css"));
  for (const [name, value] of Object.entries(site)) {
    if (name.startsWith("font-")) continue;
    assert.equal(value === "var(--primary)" ? site.primary : value, console_[name], `--${name} differs. Change both globals.css files.`);
  }
  // Dialog, sheet and sonner leave out the console's language and theme hooks. Card and chart exist only here.
  for (const name of ["alert-dialog", "badge", "button", "dropdown-menu", "input", "select", "skeleton", "switch", "table", "tabs", "textarea", "tooltip"]) {
    const path = `components/ui/${name}.tsx`;
    assert.equal(await repo("site-starter/" + path), await repo("apps/web/" + path), `Copy apps/web/${path} to site-starter/${path}.`);
  }
});
