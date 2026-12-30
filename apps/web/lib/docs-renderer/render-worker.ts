import { parentPort, workerData } from "node:worker_threads";
import { DocError } from "@waka/db/doc-source";
import { renderMarkdown } from "./render";

type RenderInput = Parameters<typeof renderMarkdown>[0];
export type RenderMessage =
  | { kind: "asset"; path: string; remainingBytes: number }
  | { kind: "done"; bytes: Uint8Array; assets: NonNullable<RenderInput["assets"]>; warnings: string[] }
  | { kind: "error"; code?: DocError["code"] };

if (!parentPort) throw new Error("Doc renderer requires a worker");
const port = parentPort;

function send(message: RenderMessage) {
  port.postMessage(message);
}

// The renderer validates paths and requests one asset at a time. Workspace access
// stays in the calling thread, with its existing user, sandbox and byte limits.
function readAsset(path: string, remainingBytes: number): Promise<Uint8Array> {
  return new Promise(resolve => {
    port.once("message", resolve);
    send({ kind: "asset", path, remainingBytes });
  });
}

try {
  const result = await renderMarkdown({ ...workerData, readAsset });
  send({ kind: "done", ...result });
} catch (error) {
  send({ kind: "error", code: error instanceof DocError ? error.code : undefined });
}
