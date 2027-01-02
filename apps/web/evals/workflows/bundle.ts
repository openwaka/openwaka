import { createRequire } from "node:module";
import { resolve } from "node:path";

// Compile the shipped client once per SDK configuration. Supply only the surrounding shell.
export async function bundle(host = "") {
  const { build } = createRequire(resolve("package.json"))("esbuild") as typeof import("esbuild");
  const script = await build({
    entryPoints: ["evals/workflows/page.tsx"], bundle: true, write: false, platform: "browser",
    loader: { ".css": "empty" }, minify: true, jsx: "automatic", logLevel: "silent",
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_POSTHOG_KEY": JSON.stringify(host ? "phc_e2e" : ""),
      "process.env.NEXT_PUBLIC_POSTHOG_HOST": JSON.stringify(host),
      "process.env": "{}",
    },
    plugins: [{ name: "workbench", setup(build) {
      build.onResolve({ filter: /^(next\/(navigation|link)|@\/(components\/workbench-state|lib\/state))$/ },
        ({ path }) => ({ path, namespace: "shell" }));
      build.onLoad({ filter: /.*/, namespace: "shell" }, () => ({ contents: `
        export default "a";
        export const useSearchParams = () => new URLSearchParams(location.search);
        export const usePathname = () => location.pathname;
        export const useRouter = () => ({});
        export const useWorkbenchOrg = () => ({ orgId: window.surface.org, organizations: [] });
        export const useDemo = () => ({ organizationId: window.surface.org, state: { reminderTargets: [] },
          channelViews: [], channelsReady: false, reloadWorkbench: async () => {} });
      ` }));
    } }],
  });
  return script.outputFiles[0].text;
}
