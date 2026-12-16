import { openChannelSecret, sealChannelSecret } from "@waka/db";
import type { SandboxSession } from "eve/sandbox";

import type { AnchorHandle, AnchorHandleStore } from "./anchor-browser";

const PURPOSE = "anchor-browser";
// Outside the mounted team and member folders, so the handle never syncs to storage. It lives as long as the sandbox.
export const ANCHOR_HANDLE_PATH = "/tmp/waka-browser/anchor-session";

type HandleSandbox = Pick<SandboxSession, "readTextFile" | "writeTextFile" | "removePath">;

/**
 * Keeps the Anchor handle in the session's sandbox, sealed with the deployment's channel secret (AES-256-GCM) and bound
 * to the Eve session. The model's shell can read or delete the file but cannot read the session inside it, forge one, or
 * reuse another chat's: a file that does not open for this session is ignored and a new browser session starts.
 */
export function sandboxHandleStore(getSandbox: () => Promise<HandleSandbox>, sessionId: string, env: NodeJS.ProcessEnv = process.env): AnchorHandleStore {
  return {
    async load() {
      const sealed = (await (await getSandbox()).readTextFile({ path: ANCHOR_HANDLE_PATH }))?.trim();
      if (!sealed) return null;
      try {
        const value = JSON.parse(openChannelSecret(sealed, env)) as Record<string, unknown>;
        if (value.p !== PURPOSE || value.s !== sessionId) return null;
        const { id, cdpUrl, snapshot } = value;
        if (typeof id !== "string" || typeof cdpUrl !== "string" || typeof snapshot !== "string") return null;
        return { id, cdpUrl, snapshot } satisfies AnchorHandle;
      } catch {
        return null;
      }
    },
    async save(handle) {
      const content = sealChannelSecret(JSON.stringify({ p: PURPOSE, s: sessionId, ...handle }), env);
      await (await getSandbox()).writeTextFile({ path: ANCHOR_HANDLE_PATH, content });
    },
    async clear() {
      await (await getSandbox()).removePath({ path: ANCHOR_HANDLE_PATH, force: true });
    },
  };
}
