import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { WAKA_RULES, patchBody, planRules } from "./vercel-waf.mjs";

it("targets the configured project and optional team and requires a project ID", () => {
  const script = fileURLToPath(new URL("./vercel-waf.mjs", import.meta.url));
  const preload = `data:text/javascript,${encodeURIComponent(`
    globalThis.fetch = async (url, { method }) => {
      console.log(method, url.href);
      return new Response(null, { status: 404 });
    };
  `)}`;
  const run = (projectId, slug = "") => spawnSync(process.execPath, ["--import", preload, script], {
    encoding: "utf8",
    env: { VERCEL_TOKEN: "fixture-token", VERCEL_PROJECT_ID: projectId, VERCEL_TEAM_SLUG: slug },
  });
  const missing = run(" ");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Set VERCEL_PROJECT_ID/);
  assert.equal(missing.stdout, "");

  for (const slug of ["fixture-team", ""]) {
    const result = run("prj_fixture", slug);
    assert.equal(result.status, 0, result.stderr);
    const url = new URL(result.stdout.split("\n")[0].slice("GET ".length));
    assert.equal(url.pathname, "/v1/security/firewall/config/active");
    assert.equal(url.searchParams.get("projectId"), "prj_fixture");
    assert.equal(url.searchParams.get("slug"), slug || null);
    assert.match(result.stdout, /dry run/);
  }
});

/** Match a path using WAF semantics: require every condition in a group and invert conditions marked neg. */
function matches(rule, path) {
  return rule.conditionGroup.some((group) =>
    group.conditions.every((condition) => {
      if (condition.type !== "path") return false;
      const hit =
        condition.op === "eq"
          ? path === condition.value
          : condition.op === "pre"
            ? path.startsWith(condition.value)
            : condition.op === "suf"
              ? path.endsWith(condition.value)
              : condition.op === "inc"
                ? condition.value.includes(path)
                : assert.fail(`unexpected op ${condition.op}`);
      return condition.neg ? !hit : hit;
    }),
  );
}

function budget(path) {
  const hits = WAKA_RULES.filter((rule) => matches(rule, path));
  assert.ok(hits.length <= 1, `${path} matches ${hits.map((rule) => rule.name).join(", ")}`);
  const limit = hits[0]?.action.mitigate.rateLimit;
  return limit ? `${limit.limit}/${limit.window}s ${limit.keys.join(",")}` : null;
}

describe("WAF rules", () => {
  it("gives each limited endpoint exactly one per-IP budget", () => {
    assert.equal(budget("/api/auth/email-otp/send-verification-otp"), "5/600s ip");
    assert.equal(budget("/api/auth/email-otp/request-email-change"), "5/600s ip");
    assert.equal(budget("/api/auth/sign-in/email-otp"), "10/60s ip");
    assert.equal(budget("/api/auth/organization/invite-member"), "20/600s ip");
    assert.equal(budget("/api/orgs/org_123/invitations/batch"), "20/600s ip");
    assert.equal(budget("/api/orgs/org_123/billing/promotion"), "30/600s ip");
    assert.equal(budget("/api/auth/subscription/upgrade"), "30/600s ip");
    assert.equal(budget("/api/me/voice"), "60/600s ip");
    assert.equal(budget("/api/auth/subscription/cancel"), "100/10s ip");
    assert.equal(budget("/api/orgs/org_123/billing"), null);
    assert.equal(budget("/api/orgs/org_123/members"), null);
    assert.equal(budget("/api/auth/sign-in/social"), "3/10s ip");
    assert.equal(budget("/api/auth/sign-in/oauth2"), "3/10s ip");
    assert.equal(budget("/api/auth/get-session"), null);
    assert.equal(budget("/api/auth/organization/accept-invitation"), "100/10s ip");
    assert.equal(budget("/api/auth/callback/google"), "100/10s ip");
    assert.equal(budget("/api/me/context"), null);
  });

  it("names every rule with the waka- prefix, uniquely", () => {
    const names = WAKA_RULES.map((rule) => rule.name);
    assert.ok(names.every((name) => name.startsWith("waka-")));
    assert.equal(new Set(names).size, names.length);
  });
});

describe("planRules", () => {
  const [first, second] = WAKA_RULES;
  const live = (rule, extra = {}) => ({ ...structuredClone(rule), id: `rule_${rule.name}`, valid: true, validationErrors: null, ...extra });

  it("inserts missing rules, keeps identical ones, updates changed ones, and ignores other rules", () => {
    const changed = live(second);
    changed.action.mitigate.rateLimit.limit += 1;
    const plan = planRules([{ id: "rule_other", name: "someone-elses-rule", active: true }, live(first), changed]);
    assert.deepEqual(
      plan.map((change) => [change.op, change.rule.name, change.id]),
      [
        ["keep", first.name, `rule_${first.name}`],
        ["update", second.name, `rule_${second.name}`],
        ...WAKA_RULES.slice(2).map((rule) => ["insert", rule.name, undefined]),
      ],
    );
    assert.ok(!plan.some((change) => change.rule.name === "someone-elses-rule"));
  });

  it("treats fields Vercel adds and omitted defaults as no change", () => {
    const echoed = live(first);
    echoed.conditionGroup[0].conditions[0].neg = false;
    assert.equal(planRules([echoed], [first])[0].op, "keep");
  });

  it("refuses to guess between two rules with the same name", () => {
    assert.throws(() => planRules([live(first), live(first)], [first]), /more than one/);
  });

  it("builds PATCH bodies", () => {
    assert.deepEqual(patchBody({ op: "insert", rule: first }), { action: "rules.insert", id: null, value: first });
    assert.deepEqual(patchBody({ op: "update", rule: first, id: "rule_x" }), { action: "rules.update", id: "rule_x", value: first });
    assert.equal(patchBody({ op: "keep", rule: first, id: "rule_x" }), null);
  });
});
