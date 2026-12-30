import { Worker } from "node:worker_threads";
import { DocError } from "@waka/db";
import renderer from "../generated/docs-worker.json";
import type { renderMarkdown } from "./render";
import type { RenderMessage } from "./render-worker";

export { detectDocLocale } from "./locale";

const RENDER_TIMEOUT_MS = 10_000;

// The URL is generated solely from the renderer at build time. Document contents
// travel as structured data, never as part of the module or its imports.
const workerUrl = new URL(renderer.url);

export const renderDocMarkdown: typeof renderMarkdown = async ({ readAsset, ...input }) => {
  const worker = new Worker(workerUrl, { workerData: input, env: {}, execArgv: [] });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Awaited<ReturnType<typeof renderMarkdown>>>((resolve, reject) => {
      timer = setTimeout(() => reject(new DocError("render_timeout")), RENDER_TIMEOUT_MS);
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("Doc renderer exited before returning a result")));
      worker.on("message", async (message: RenderMessage) => {
        try {
          switch (message.kind) {
            case "asset":
              if (!readAsset) throw new DocError("unsupported_resources");
              worker.postMessage(await readAsset(message.path, message.remainingBytes));
              break;
            case "done":
              resolve({ bytes: Buffer.from(message.bytes), assets: message.assets, warnings: message.warnings });
              break;
            case "error":
              reject(message.code ? new DocError(message.code) : new Error("Could not render the document"));
              break;
          }
        } catch (error) {
          reject(error);
        }
      });
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
};
