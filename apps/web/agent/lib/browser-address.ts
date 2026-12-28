import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import type { SandboxSession } from "eve/sandbox";

import { appBaseURL } from "../../lib/auth/origin";

/** The port the browser's live view listens on in its sandbox (browser-guard.ts). */
export const LIVE_PORT = 8931;

/** Whether this deployment can show the browser. The Docker forwarder listens on this machine only, so it serves a person who runs Waka on it. */
export const showsBrowser = () => Boolean(process.env.VERCEL) || ["localhost", "127.0.0.1"].includes(new URL(appBaseURL() ?? "http://localhost").hostname);

/** Where the person's own browser reaches the live view, or null when this deployment has no way to. */
export async function liveBrowserAddress(sessionId: string, sandbox: Pick<SandboxSession, "run">): Promise<string | null> {
  if (process.env.VERCEL) {
    const { Sandbox } = await import("@vercel/sandbox");
    // Eve does not tell a tool its sandbox's name, but tags the sandbox with the session.
    const { sandboxes: [found] } = await Sandbox.list({ tags: { sessionId }, limit: 1 });
    return found ? (await Sandbox.get({ name: found.name })).domain(LIVE_PORT).replace(/^http/, "ws") : null;
  }
  if (!showsBrowser()) return null;
  const { stdout } = await sandbox.run({ command: "hostname" });
  return `ws://127.0.0.1:${await dockerPort(stdout.trim())}`;
}

const forwarders = new Map<string, Promise<number>>();
const CONNECT = `const s=require("net").connect(${LIVE_PORT},"127.0.0.1");process.stdin.pipe(s).pipe(process.stdout);s.on("error",()=>{}).on("close",()=>process.exit())`;

/** Eve publishes no port of a Docker sandbox, so each connection goes through `docker exec`. */
function dockerPort(container: string): Promise<number> {
  const started = forwarders.get(container) ?? (async () => {
    const server = createServer(client => {
      const relay = spawn(process.env.EVE_DOCKER_PATH?.trim() || "docker", ["exec", "-i", container, "node", "-e", CONNECT], { stdio: ["pipe", "pipe", "ignore"] });
      relay.on("error", () => client.destroy());
      relay.stdin.on("error", () => client.destroy());
      client.on("error", () => {}).on("close", () => relay.stdin.destroy());
      client.pipe(relay.stdin);
      relay.stdout.pipe(client);
    }).unref();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return (server.address() as AddressInfo).port;
  })();
  forwarders.set(container, started);
  return started;
}
