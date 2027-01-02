import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";

const web = fileURLToPath(new URL("../", import.meta.url));

// Catch the known imports in a clean checkout without doing a Next build in every test shard.
it("keeps articles, landing copy and optional renderers out of chat's static imports", () => {
  for (const file of ["lib/skill-showcase.ts", "lib/billing-copy.ts", "lib/reminder-destination.ts", "components/ai-elements/message.tsx"]) {
    const source = readFileSync(resolve(web, file), "utf8");
    for (const [, spec] of source.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm)) {
      assert.doesNotMatch(spec, /\/messages\/|\/skill-solutions(?:\.json)?$|^@streamdown\/(?:code|mermaid)$/, `${file} statically loads ${spec}`);
    }
  }
});

// Needs a fresh production build, which the chat-bundle CI job makes. Never run it during a deployment, where a failure would
// block the release after its migrations. Count shared chunks once, including the Next runtime.
const BUDGET_KIB = 1150;
if (process.env.WAKA_CHECK_CHAT_BUNDLE === "1") {
  it(`keeps the initial chat JavaScript within ${BUDGET_KIB} KiB gzip`, () => {
    const dist = resolve(web, process.env.WAKA_NEXT_DIST_DIR || ".next");
    const { rootMainFiles } = JSON.parse(readFileSync(resolve(dist, "build-manifest.json"), "utf8"));
    const route = "/(app)/(workbench)/chat/page";
    const context = { __RSC_MANIFEST: {} as Record<string, { entryJSFiles: Record<string, string[]> }> };
    runInNewContext(readFileSync(resolve(dist, `server/app${route}_client-reference-manifest.js`), "utf8"), context);
    const entries = Object.values(context.__RSC_MANIFEST[route].entryJSFiles).flat();
    assert.ok(entries.length && rootMainFiles.length, "Check the Next.js entry manifest format");
    const files = new Set([...rootMainFiles, ...entries].filter(file => file.endsWith(".js")).map(file => file.replace(/^\/_next\//, "")));
    let bytes = 0;
    for (const file of files) bytes += gzipSync(readFileSync(resolve(dist, decodeURIComponent(file))), { level: 9 }).length;
    console.log(`Chat loads ${(bytes / 1024).toFixed(2)} KiB gzip`);
    assert.ok(bytes <= BUDGET_KIB * 1024, `Chat loads ${(bytes / 1024).toFixed(2)} KiB gzip. Check static imports and defer optional code.`);
  });
}
