import assert from "node:assert/strict";
import { test } from "node:test";

import { applicationRequired, earlyAccessSince } from "./early-access-config";

const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

test("a deployment that sets nothing takes no applications", () => {
  assert.equal(earlyAccessSince(env({})), null);
  assert.equal(applicationRequired(env({})), false);
  assert.equal(applicationRequired(env({ WAKA_EARLY_ACCESS_OPEN: "1" })), false);
});

test("applications are required until a person opens sign-up, and the time stays known after that", () => {
  const since = "2030-01-31T00:00:00Z";
  assert.equal(applicationRequired(env({ WAKA_EARLY_ACCESS_SINCE: since })), true);
  const open = env({ WAKA_EARLY_ACCESS_SINCE: since, WAKA_EARLY_ACCESS_OPEN: "1" });
  assert.equal(applicationRequired(open), false);
  assert.equal(earlyAccessSince(open)?.toISOString(), "2030-01-31T00:00:00.000Z");
});

test("a time that cannot be read stops the deployment instead of opening or closing it", () => {
  assert.throws(() => applicationRequired(env({ WAKA_EARLY_ACCESS_SINCE: "soon" })), /ISO time/);
});
