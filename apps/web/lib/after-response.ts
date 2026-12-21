// The .js entry also loads in the Eve agent, which imports the auth config for web chat (Node ESM needs the extension).
import { waitUntil } from "@vercel/functions";
import { after } from "next/server.js";

/**
 * Run `task` without delaying the caller: after the response in Next.js, in the background in the Eve agent and in
 * scripts. The task must handle its own errors.
 */
export function afterResponse(task: () => Promise<void>) {
  try {
    after(task);
  } catch {
    // Outside a Next.js request: the Eve agent and local scripts.
    const done = task();
    if (process.env.VERCEL) waitUntil(done);
  }
}
