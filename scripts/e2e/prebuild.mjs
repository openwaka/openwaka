#!/usr/bin/env node
// Makes the build for a run with WAKA_E2E_PREBUILT=1 (one-build.mjs).
import { BUILD_DIR, BUILD_ENV, build } from "./one-build.mjs";
import { buildStackEnv } from "./stack.mjs";

// Nothing connects to the database during the build.
const env = buildStackEnv({ dev: {}, databaseUrl: "postgresql://waka:waka@127.0.0.1:1/none", webPort: 3000, distDir: BUILD_DIR, extra: BUILD_ENV });
console.log(`${build(env)} files hold a placeholder`);
