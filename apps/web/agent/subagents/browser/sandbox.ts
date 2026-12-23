import { BLOCKED_SUBNETS } from "@waka/connector-client/mcp";
import { defineSandbox, type SandboxSession } from "eve/sandbox";
import { DockerSandbox } from "eve/sandbox/docker";
import { VercelSandbox } from "eve/sandbox/vercel";

import { logEvent } from "../../../lib/event-log";
import { cloudBrowserInstalled } from "../../../lib/feature-flags";
import { LIVE_PORT } from "../../lib/browser-address";
import { BROWSER_SETUP, installBrowser } from "../../lib/browser-runtime";
import { VERCEL_WORKSPACE_IMAGE } from "../../sandbox";

/** Without the feature a build prepares nothing here, so it cannot take longer or fail because of it. */
const prepare = cloudBrowserInstalled()
  ? async (sandbox: Pick<SandboxSession, "run">) => {
    try {
      await installBrowser(sandbox);
    } catch (error) {
      logEvent("sandbox.failed", { reason: "prepare_failed" }, "ERROR");
      throw error;
    }
  }
  : undefined;
/** Eve does not see that `prepare` is missing, so a template from before the feature was turned on needs a name of its own. */
const env = { WAKA_BROWSER_SETUP: prepare ? BROWSER_SETUP : "none" };

/**
 * The browser's own sandbox. The chat's sandbox runs commands the model writes, so a browser there could be driven, and its
 * cookies read, from bash. This one has no command or file tool.
 */
export const environment = process.env.VERCEL
  ? VercelSandbox.environment({
    image: VERCEL_WORKSPACE_IMAGE,
    env,
    ports: [LIVE_PORT],
    // A second layer under the browser's proxy. Docker has none: there the proxy alone keeps pages out of private networks.
    networkPolicy: {
      allow: { "*": [] },
      subnets: { deny: BLOCKED_SUBNETS.ipv4.map(([network, prefix]) => `${network}/${prefix}`) },
    },
    prepare,
  })
  : DockerSandbox.environment({ env, prepare });

export default defineSandbox(() => environment.open());
