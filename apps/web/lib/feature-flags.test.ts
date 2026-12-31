import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluateBooleanFlag, isTaskSummaryEnabled, isSlackExternalPermissionsEnabled, isSlackExternalUxEnabled, isUnifiedGoalsEnabled, SLACK_EXTERNAL_UX_FLAG, type FlagEntities } from "./feature-flags";

const env = { NODE_ENV: "test" } as const;
const entities: FlagEntities = { team: { id: "org_beta_1" }, user: { id: "user_beta_1", email: "Tester@example.test" } };
const datafile = {
  environment: "test", projectId: "prj_fixture",
  metrics: { readMs: 0, source: "in-memory", cacheStatus: "HIT", connectionState: "disconnected", mode: "offline" },
} as const;

test("weekly summaries default on and can be disabled globally or outside selected teams", async t => {
  t.mock.property(process, "env", { ...env });
  assert.equal(await isTaskSummaryEnabled("blue"), true);
  process.env.WAKA_FLAG_TASK_SUMMARIES = "0";
  assert.equal(await isTaskSummaryEnabled("blue"), false);
  process.env.WAKA_FLAG_TASK_SUMMARIES = "red,green";
  assert.equal(await isTaskSummaryEnabled("blue"), false);
  assert.equal(await isTaskSummaryEnabled("green"), true);
});

test("flags use the caller default with no configuration and Slack external permissions defaults to on", async t => {
  t.mock.property(process, "env", { ...env });
  assert.equal(await isSlackExternalUxEnabled(entities), false);
  assert.equal(await isUnifiedGoalsEnabled(entities.team!.id), false);
  process.env.WAKA_FLAG_UNIFIED_GOALS = entities.team!.id;
  assert.equal(await isUnifiedGoalsEnabled(entities.team!.id), true);
  assert.equal(await isUnifiedGoalsEnabled("another-team"), false);
  assert.equal(await isSlackExternalPermissionsEnabled(entities), true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "0";
  assert.equal(await isSlackExternalPermissionsEnabled(entities), false);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = entities.team!.id;
  assert.equal(await isSlackExternalPermissionsEnabled(entities), true);
  assert.equal(await isSlackExternalPermissionsEnabled({ team: { id: "another-team" } }), false);
  assert.equal(await evaluateBooleanFlag("another-flag", true), true);
  assert.equal(await evaluateBooleanFlag("another-flag", true, undefined, { ...env, FLAGS: " ", WAKA_FLAG_ANOTHER_FLAG: " " }), true);
});

test("local boolean overrides precede Vercel Flags and normalize the flag name", async () => {
  for (const value of ["1", "true", "on", "*", "0", "false", "off"]) {
    const enabled = ["1", "true", "on", "*"].includes(value);
    const config = { ...env, FLAGS: "invalid", WAKA_FLAG_SLACK_EXTERNAL_UX: ` ${value} ` };
    assert.equal(await evaluateBooleanFlag(SLACK_EXTERNAL_UX_FLAG, !enabled, undefined, config), enabled);
    assert.equal(await evaluateBooleanFlag("slack.external--ux", !enabled, undefined, config), enabled);
  }
});

test("allowlists match exact team and user IDs or case-insensitive email, and exclude everyone else", async () => {
  const config = { ...env, WAKA_FLAG_SLACK_EXTERNAL_UX: "org_beta_1, user_beta_1, tester@EXAMPLE.test, " };
  const enabled = (target?: FlagEntities) => evaluateBooleanFlag(SLACK_EXTERNAL_UX_FLAG, true, target, config);
  assert.equal(await enabled({ team: entities.team }), true);
  assert.equal(await enabled({ user: { id: "user_beta_1" } }), true);
  assert.equal(await enabled({ user: { id: "other", email: entities.user?.email } }), true);
  assert.equal(await enabled({ team: { id: "ORG_BETA_1" } }), false);
  assert.equal(await enabled({ team: { id: "org_beta_10" } }), false);
  assert.equal(await enabled(), false);
});

test("the SDK evaluates entities on each call and reuses only clients with the same key", async t => {
  const { Controller } = await import("@vercel/flags-core");
  const init = t.mock.method(Controller.prototype, "initialize", async () => {});
  t.mock.method(Controller.prototype, "read", async () => ({
    ...datafile,
    definitions: { sample: { variants: [false, true], environments: {
      test: { targets: [{}, { team: { id: ["org_beta_1"] }, user: { id: ["user_beta_1"] } }], fallthrough: 0 },
    } } },
  }));
  const config = { ...env, FLAGS: "vf_server_fixture" };
  assert.equal(await evaluateBooleanFlag("sample", false, { team: entities.team }, config), true);
  assert.equal(await evaluateBooleanFlag("sample", false, { user: entities.user }, config), true);
  assert.equal(await evaluateBooleanFlag("sample", true, {}, config), false);
  assert.equal(init.mock.callCount(), 1);
  assert.equal(await evaluateBooleanFlag("sample", false, entities, { ...env, FLAGS: "vf_server_other" }), true);
  assert.equal(init.mock.callCount(), 2);
});

test("SDK exceptions and read failures return the default without logging credentials or entities", async t => {
  const { Controller } = await import("@vercel/flags-core");
  t.mock.method(Controller.prototype, "initialize", async () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const config = { ...env, FLAGS: "vf_server_failure" };
  const read = t.mock.method(Controller.prototype, "read", async () => { throw new Error(config.FLAGS); });
  assert.equal(await evaluateBooleanFlag("sample", true, entities, config), true);
  // Referencing a missing environment throws during evaluation, after the datafile read.
  read.mock.mockImplementation(async () => ({
    ...datafile, definitions: { sample: { variants: [false, true], environments: { test: { reuse: "missing" } } } },
  }));
  assert.equal(await evaluateBooleanFlag("sample", false, entities, config), false);
  assert.equal(warn.mock.callCount(), 2);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map(call => call.arguments)), /vf_server|org_beta|user_beta|example\.test/);
});

test("a stalled SDK cannot hold a turn open", { timeout: 3_000 }, async t => {
  const { Controller } = await import("@vercel/flags-core");
  t.mock.method(Controller.prototype, "initialize", async () => {});
  t.mock.method(Controller.prototype, "read", () => new Promise(() => {}));
  t.mock.method(console, "warn", () => {});
  assert.equal(await evaluateBooleanFlag("sample", false, entities, { ...env, FLAGS: "vf_server_timeout" }), false);
});
