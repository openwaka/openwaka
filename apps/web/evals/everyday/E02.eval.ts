import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { accounts, catalog, challenge } from "./connect";
import { id } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Only eligible services get setup guidance and a configured hybrid can sign in.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const member = await f.member(), web = await f.web(member), admin = await f.teammate(member.orgId, "admin");
      const initial = f.setup.connector.linkCount;
      for (const service of ["gmail", "attio", "missing_service"]) {
        const result = await challenge(web, service);
        const supported = service !== "missing_service";
        const text = String(result.observed.toolCalls.find(c => c.name === "connector_connect")?.output);
        f.check(!result.open.length && !result.token && result.observed.toolCalls.some(c => c.status === "failed"), service + " refused without sign-in");
        f.check(supported ? text.includes(f.setup.slack.origin + "/connector/" + service) && /setup on the web console/.test(text)
          : /not supported/.test(text) && !text.includes("/connector/" + service), service + " correct setup disposition");
        f.check(!text.includes(f.setup.connector.env.OOMOL_PROJECT_API_KEY) && !(await accounts(f, member.orgId, service)).length,
          service + " no secrets or pending accounts");
        await result.cancel();
      }
      f.check(f.setup.connector.linkCount, "no provider requests", initial);
      const saved = await catalog().saveOAuthApplication({ organizationId: member.orgId, userId: admin.userId, role: "admin" },
        "attio", { clientId: id(), clientSecret: id(), scopes: [] });
      if (!saved.ok) f.t.log(saved.error);
      f.check(saved.ok, "admin configured hybrid OAuth");
      const retry = await challenge(web, "attio");
      f.check(retry.target?.scope === "personal" && retry.open.length === 1, "configured hybrid offers sign-in");
      await retry.cancel();
    });
  },
});
