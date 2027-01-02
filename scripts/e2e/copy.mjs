// The texts of the web app as its own files have them, for specs that look for one with the product's name in it. A text read
// from here follows by itself when the name changes.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { root } from "../root-env.mjs";

const web = resolve(root, "apps/web/package.json");
// The app's files have JSX and its own import paths, which Node does not read.
const { tsImport } = await import(pathToFileURL(createRequire(web).resolve("tsx/esm/api")).href);

/** Load a TypeScript file of apps/web. */
export const load = (path) => tsImport("./" + path, { parentURL: pathToFileURL(web).href, tsconfig: resolve(root, "apps/web/tsconfig.json") });

/** The console's dictionary by language and key (apps/web/lib/i18n.tsx). `appName` is the product's name. */
export const { DICTIONARY: copy } = await load("lib/i18n.tsx");
