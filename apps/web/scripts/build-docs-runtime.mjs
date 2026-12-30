import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(join(root, "package.json"));
const outDir = join(root, "public/docs-runtime");

for (const version of ["v1", "v2"]) await mkdir(join(outDir, version), { recursive: true });
// Both versions load the same Mermaid file. The first version of the reader script is kept as it was published.
const mermaidDist = join(dirname(require.resolve("mermaid/package.json")), "dist/mermaid.min.js");
await copyFile(mermaidDist, join(outDir, "v1/mermaid.min.js"));
await copyFile(join(root, "lib/docs-runtime/v1/ui.js"), join(outDir, "v1/ui.js"));

await build({
  absWorkingDir: root,
  entryPoints: ["lib/docs-runtime/v2/ui.ts"],
  outfile: "public/docs-runtime/v2/ui.js",
  platform: "browser",
  target: ["es2022"],
  format: "iife",
  bundle: true,
  minify: true,
});

// Keep the bytes referenced by published documents available at their original URLs. To change a file after its
// release, add a version.
for (const [file, expected] of Object.entries({
  "v1/ui.js": "5057b9438e53ab302f7c06d60f617c4d181179220c459117cae1071263eacc00",
  "v2/ui.js": "ab13e6297452b60f5e6a6ffc467837f23b7721b6721d7843a408664186ce3729",
  "v1/mermaid.min.js": "336df803d87a38b70a01e736e666c8f7601d2ce42f5e47c8fafe5d721074b9a3",
})) {
  const digest = createHash("sha256").update(await readFile(join(outDir, file))).digest("hex");
  if (digest !== expected) throw new Error("Published docs runtime changed: " + file);
}
