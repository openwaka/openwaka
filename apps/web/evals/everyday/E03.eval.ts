import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { accounts, challenge, companionApi, start } from "./connect";

export default defineEval<typeof config>({
  description: "Authorization validates service IDs before a transient catalog failure can mint a link.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const provider = f.setup.connector;
      const before = provider.linkCount;
      for (const [label, service, valid] of [["hyphen", "task-board", false], ["65", "x".repeat(65), false],
        ["underscore", "task_board", true], ["64", "x".repeat(64), true]] as const) {
        const web = await f.web(await f.member());
        const key = "GET /v1/providers/" + service, fault = { hits: 0, status: 502, service };
        provider.overrides.set(key, fault);
        try {
          const flow = await challenge(web, service);
          fault.status = 200;
          const page = flow.token && await companionApi().readChatConnect(flow.token, web.actor.userId);
          if (valid) {
            f.check(fault.hits >= 2 && flow.target?.scope === "personal" && !!page && page.ok && page.summary.mode === "oauth",
              label + " usable summary after recovery");
          } else {
            if (flow.token && (fault.hits < 1 || page && page.ok || (await start(web, flow.token)).state !== "expired"))
              throw new Error("Unexpected invalid link disposition");
            f.t.log(JSON.stringify({ label, challenge: !!flow.token, startExpired: !!flow.token, catalogHits: fault.hits }));
            f.check(!flow.token && !flow.open.length && flow.observed.toolCalls.some(c =>
              c.name === "integration_connect" && (c.status === "failed" || c.status === "rejected")),
              label + ".reject-before-token");
          }
          f.check(!(await accounts(f, web.actor.orgId, service)).length, label + " no pending account");
          await flow.cancel();
        } finally { provider.overrides.delete(key); }
      }
      const missing = await challenge(await f.web(await f.member()), "unknown_service");
      f.check(!missing.open.length && /not supported/.test(String(missing.observed.toolCalls[0]?.output)), "404 stays unsupported");
      f.check(provider.linkCount, "no provider grants", before);
      await missing.cancel();
    });
  },
});
