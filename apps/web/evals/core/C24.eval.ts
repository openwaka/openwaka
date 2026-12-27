import { turn } from "../everyday/fixture";
import { admin } from "../workflows/fixture";
import { protocolCase } from "./fixture";

export default protocolCase("C24", "An admin without a scope gets a service's link at once through either connector entry point and picks the scope on its page. An unknown service gets none.", async f => {
  const web = await f.web(await admin(f)), provider = f.setup.connector;
  const { openConnectLink } = await import("../../lib/connect-link");
  const links = provider.linkCount, attempts = provider.attempts.length;
  for (const [path, toolName, input] of [
    ["connect", "integration_connect", { action: "connect", source: "oomol", service: "attio" }],
    ["read", "integration_execute", { actionId: "attio.get_account", input: {} }],
    ["absent", "integration_connect", { action: "connect", source: "oomol", service: "missing_service" }],
  ] as const) {
    const asked = await turn(web, [[{ toolName, input }]], path + " without scope");
    const call = asked.observed.toolCalls.find(c => c.name === toolName), message = String(call?.output);
    const url = asked.open[0]?.request.link?.url, link = url ? openConnectLink(new URL(url).pathname.split("/").at(-1)!) : null;
    f.check(path === "absent" ? call?.status === "failed" && !asked.open.length && /not supported/.test(message) && !/\/connect(or)?\//.test(message) :
      asked.open.length === 1 && link?.service === "attio" && link.userId === web.actor.userId && link.chooseScope === true, path + " disposition");
    f.check(!(message + JSON.stringify(asked.open)).includes(provider.env.OOMOL_PROJECT_API_KEY), path + " no secret");
  }
  f.check(links === provider.linkCount && attempts === provider.attempts.length &&
    !(await f.sql('SELECT id FROM connection WHERE "organizationId"=$1', web.actor.orgId)).length, "no account or provider effects");
});
