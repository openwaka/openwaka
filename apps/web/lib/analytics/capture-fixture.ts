import { setTimeout as sleep } from "node:timers/promises";
import type { TestContext } from "node:test";
import { gunzipSync } from "node:zlib";

export type SentEvent = { event: string; distinct_id: string; uuid?: string; timestamp?: string; options?: { process_person_profile?: boolean }; properties: Record<string, unknown> };

/**
 * Turn product analytics on for one test and collect what the real SDK sends. Other requests pass to the fetch already in
 * place, so call this after a test's own fetch mock. `next()` waits for the next event; `none()` checks that nothing is left.
 */
export function captureProductEvents(t: Pick<TestContext, "after">, respond: () => Response | Promise<Response> = () => Response.json({ status: 1, results: {} })) {
  const host = "https://posthog.test";
  const saved = { fetch: globalThis.fetch, key: process.env.POSTHOG_KEY, host: process.env.POSTHOG_HOST };
  const queue: SentEvent[] = [];
  process.env.POSTHOG_KEY = "phc_test";
  process.env.POSTHOG_HOST = host;
  globalThis.fetch = async (input, init) => {
    if (!String(input instanceof Request ? input.url : input).startsWith(host)) return saved.fetch(input, init);
    const raw = Buffer.from(await new Response(init?.body).arrayBuffer());
    const body = JSON.parse((raw[0] === 0x1f ? gunzipSync(raw) : raw).toString("utf8")) as { batch?: SentEvent[] };
    queue.push(...body.batch ?? []);
    return respond();
  };
  t.after(() => {
    globalThis.fetch = saved.fetch;
    for (const [name, value] of [["POSTHOG_KEY", saved.key], ["POSTHOG_HOST", saved.host]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  return {
    async next(): Promise<SentEvent> {
      for (let waited = 0; !queue.length && waited < 3_000; waited += 10) await sleep(10);
      const event = queue.shift();
      if (!event) throw new Error("No product event was sent");
      return event;
    },
    async none() {
      await sleep(100);
      if (queue.length) throw new Error(`Unexpected product events: ${JSON.stringify(queue)}`);
    },
  };
}

/** The properties Waka set, without the ones the SDK adds. */
export function ownProperties({ properties }: SentEvent) {
  return Object.fromEntries(Object.entries(properties).filter(([name]) => !name.startsWith("$") || name === "$set"));
}
