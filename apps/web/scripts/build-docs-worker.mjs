import { writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Eve emits several independent functions. Embed the worker in each consumer's bundle
// so a packaged function needs neither the source tree nor a separate file trace.
const result = await build({
  absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
  entryPoints: ["lib/docs-renderer/render-worker.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node24",
  minify: true,
  write: false,
  metafile: true,
});
for (const { imports } of Object.values(result.metafile.outputs)) {
  for (const { path } of imports) {
    if (!isBuiltin(path)) throw new Error(`Unexpected external dependency in Doc renderer: ${path}`);
  }
}
const url = "data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64");
await writeFile(new URL("../lib/generated/docs-worker.json", import.meta.url), JSON.stringify({ url }));
