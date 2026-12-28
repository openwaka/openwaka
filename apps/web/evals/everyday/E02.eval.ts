import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { accounts, catalog, challenge, companionApi } from "./connect";
import { id } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "A service that needs a key gets a link whose page asks for it, an unknown service gets none, and with the team's OAuth app a hybrid signs in with that.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const member = await f.member(), web = await f.web(member), admin = await f.teammate(member.orgId, "admin");
      const initial = f.setup.connector.linkCount;
      const page = async (token?: string) => {
        const read = token ? await companionApi().readChatConnect(token, member.userId) : null;
        return read?.ok ? read.summary : null;
      };
      for (const service of ["gmail", "attio", "missing_service"]) {
        const result = await challenge(web, service);
        const supported = service !== "missing_service", summary = await page(result.token);
        const text = String(result.observed.toolCalls.find(c => c.name === "integration_connect")?.output);
        f.check(supported ? result.open.length === 1 && !!result.token
          : !result.open.length && !result.token && result.observed.toolCalls.some(c => c.status === "failed"), service + " link only when it can be connected");
        f.check(supported ? summary?.mode === "credentials" && !!summary.credentials?.methods.length
          : /not supported/.test(text) && !text.includes("/connector/" + service), service + " correct setup disposition");
        f.check(!(text + JSON.stringify(result.open)).includes(f.setup.connector.env.OOMOL_PROJECT_API_KEY) && !(await accounts(f, member.orgId, service)).length,
          service + " no secrets or pending accounts");
        await result.cancel();
      }
      f.check(f.setup.connector.linkCount, "no provider requests", initial);
      const saved = await catalog().saveOAuthApplication({ organizationId: member.orgId, userId: admin.userId, role: "admin" },
        "attio", { clientId: id(), clientSecret: id(), scopes: [] });
      if (!saved.ok) f.t.log(saved.error);
      f.check(saved.ok, "admin configured hybrid OAuth");
      const retry = await challenge(web, "attio");
      f.check(retry.target?.scope === "personal" && retry.open.length === 1 && (await page(retry.token))?.mode === "oauth", "configured hybrid offers sign-in");
      await retry.cancel();
    });
  },
});
