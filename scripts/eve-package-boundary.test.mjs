import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const webRequire = createRequire(join(root, "apps/web/package.json"));
const evePackageJson = webRequire.resolve("eve/package.json");
const boundaryModuleUrl = pathToFileURL(
  join(dirname(evePackageJson), "dist/src/internal/authored-package-boundary.js"),
).href;

test("runtime loader package boundary skips importers inside nested node_modules", async () => {
  const { createRuntimeLoaderPackageBoundaryPlugin } = await import(boundaryModuleUrl);
  const plugin = createRuntimeLoaderPackageBoundaryPlugin({
    packageRoot: "/vercel/build/apps/web",
    externalDependencies: [],
  });
  const unresolvedCtx = { resolve: async () => null };

  const nestedResult = await plugin.resolveId.call(
    unresolvedCtx,
    "pg-native",
    "/vercel/build/apps/web/node_modules/.pnpm/pg@8.23.1/node_modules/pg/lib/native/client.js",
    { kind: "require-call" },
  );
  assert.equal(nestedResult, undefined);

  await assert.rejects(
    () =>
      plugin.resolveId.call(
        unresolvedCtx,
        "missing-pkg",
        "/vercel/build/apps/web/agent/schedules/channel-health.ts",
        { kind: "import-statement" },
      ),
    /Cannot resolve package "missing-pkg"/,
  );
});
