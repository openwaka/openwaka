import { turn } from "../everyday/fixture";
import { admin } from "../workflows/fixture";
import { protocolCase } from "./fixture";

export default protocolCase("C24", "An admin without a scope gets a service's disposition at once through either connector entry point, with no scope question.", async f => {
  const web = await f.web(await admin(f)), provider = f.setup.connector;
  const links = provider.linkCount, attempts = provider.attempts.length;
  for (const [path, toolName, input] of [
    ["connect", "connector_connect", { service: "attio" }],
    ["read", "connector_execute_action", { actionId: "attio.get_account", input: {} }],
    ["absent", "connector_connect", { service: "missing_service" }],
  ] as const) {
    const asked = await turn(web, [[{ toolName, input }]], path + " without scope");
    const call = asked.observed.toolCalls.find(c => c.name === toolName), message = String(call?.output);
    f.check(call?.status === "failed" && !asked.open.length && (path === "absent" ?
      /not supported/.test(message) && !message.includes("/connector/") :
      message.includes(f.setup.slack.origin + "/connector/attio") && message.includes("setup on the web console")), path + " disposition");
    f.check(!message.includes(provider.env.OOMOL_PROJECT_API_KEY) && !message.includes("/connect/"), path + " no secret or sign-in link");
  }
  f.check(links === provider.linkCount && attempts === provider.attempts.length &&
    !(await f.sql('SELECT id FROM connection WHERE "organizationId"=$1', web.actor.orgId)).length, "no account or provider effects");
});
