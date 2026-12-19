import { startFakePosthog } from "../../../../scripts/e2e/fake-posthog.mjs";
import { until } from "../slack/observe";
import type { Case } from "../user-cases/fixture";

export type Collector = Awaited<ReturnType<typeof startFakePosthog>>;
export async function collect(f: Case, run: (sink: Collector, flush: () => Promise<void>) => Promise<void>) {
  const sink = await startFakePosthog();
  const before = { ...process.env }, original = globalThis.fetch;
  const active = new Set<Promise<Response>>();
  // Server and agent producers use captureImmediate. Drain the actual SDK requests.
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== sink.origin) return original(input, init);
    const pending = original(input, init);
    active.add(pending);
    try { return await pending; } finally { active.delete(pending); }
  };
  const flush = async () => {
    // The SDK can prepare and compress a batch asynchronously before invoking fetch.
    await new Promise<void>(resolve => setTimeout(resolve, 100));
    await until("local analytics drain", () => !active.size, f.signal, 5000);
  };
  try {
    Object.assign(process.env, sink.env);
    await run(sink, flush);
    await flush();
  } finally {
    globalThis.fetch = original;
    for (const key of Object.keys(sink.env)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    await sink.close();
  }
}
