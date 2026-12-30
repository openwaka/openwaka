import assert from "node:assert/strict";
import { test } from "node:test";

import { applicationRequired, earlyAccessGateSince, earlyAccessSince } from "./early-access-config";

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

test("the gate can start later than applications, never earlier and never alone", () => {
  const since = "2030-01-31T00:00:00Z";
  const gate = (value: string, start = since) => earlyAccessGateSince(env({ WAKA_EARLY_ACCESS_SINCE: start, WAKA_EARLY_ACCESS_GATE_SINCE: value }))?.toISOString();
  assert.equal(gate(""), "2030-01-31T00:00:00.000Z");
  assert.equal(gate("2030-02-02T00:00:00Z"), "2030-02-02T00:00:00.000Z");
  assert.equal(gate("2030-01-01T00:00:00Z"), "2030-01-31T00:00:00.000Z");
  assert.equal(gate("2030-02-02T00:00:00Z", ""), undefined);
  assert.equal(applicationRequired(env({ WAKA_EARLY_ACCESS_GATE_SINCE: since })), false);
});

test("a time that cannot be read stops the deployment instead of opening or closing it", () => {
  assert.throws(() => applicationRequired(env({ WAKA_EARLY_ACCESS_SINCE: "soon" })), /ISO time/);
  assert.throws(() => applicationRequired(env({ WAKA_EARLY_ACCESS_SINCE: "2030-01-31T00:00:00Z", WAKA_EARLY_ACCESS_GATE_SINCE: "soon" })), /GATE_SINCE must be an ISO time/);
});
