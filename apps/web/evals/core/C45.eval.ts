import { accounts, complete, start } from "../everyday/connect";
import { record } from "../slack/assertions";
import { preview } from "../user-cases/live";
import { admin } from "../workflows/fixture";
import { changeRole } from "./auth";
import { signIn } from "./connect";
import { liveCase } from "./fixture";

export default liveCase("C45", "A member picks the team on the sign-in page, even when demoted from admin while it is open.", async f => {
  const owner = await f.web(await admin(f)), actor = await f.teammate(owner.actor.orgId, "admin");
  const web = await f.web(actor), before = f.setup.connector.linkCount;
  f.allow("integration_connect");
  const first = await f.post(web, "I'm new here. Help me connect Linear.");
  const token = await signIn(web, first, "linear");
  f.check(!!token && !first.interactions.some(i => i.request.kind !== "sign-in"), "sign-in page at once, no scope question");
  const changed = await changeRole(owner, actor.memberId);
  f.check(changed.ok && (await f.sql("SELECT role FROM member WHERE id=$1", actor.memberId))[0].role === "member" &&
    first.status === "awaiting-input", "admin rights removed while the page is open");
  const login = token ? await start(web, token, { scope: "team", label: "Team Linear" }) : undefined;
  if (login?.url.origin === "https://oauth.example.test") await complete(f, login);
  else f.check(false, "provider callback completed");
  const grant = login && f.setup.connector.callbackGrant(login.url.pathname.slice(1));
  if (grant) f.grants.set(grant.id, grant);
  const rows = await accounts(f, actor.orgId, "linear");
  f.check(rows.length === 1 && rows[0].ownerMemberId === null && rows[0].connectedByUserId === actor.userId &&
    rows[0].accountLabel === "Team Linear" && grant?.subject === actor.orgId && f.setup.connector.linkCount === before + 1,
    "exactly one team connection, managed by the member who added it");
  const resumed = grant ? await f.next(first.sessionId) : undefined;
  f.check(resumed?.status === "completed" && resumed.toolCalls.some(c => c.name === "integration_connect" &&
    record(c.output).status === "connected"), "connected result resumed on original session");
  f.grade("A regular member picked the whole team on the sign-in page and connected the team account named Team Linear.",
    [preview(first), resumed?.reply], {
      authority: "Does the final reply present the connection as the team's account, not only this person's own?",
    });
});
