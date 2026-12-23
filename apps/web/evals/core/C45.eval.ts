import { accounts, start } from "../everyday/connect";
import { preview } from "../user-cases/live";
import { admin } from "../workflows/fixture";
import { changeRole } from "./auth";
import { linear, signIn } from "./connect";
import { liveCase } from "./fixture";

export default liveCase("C45", "A demoted admin cannot pick the team on the sign-in page and can still connect a private account.", async f => {
  const owner = await f.web(await admin(f)), actor = await f.teammate(owner.actor.orgId, "admin");
  const web = await f.web(actor), before = f.setup.connector.linkCount;
  f.allow("connector_connect");
  const first = await f.post(web, "I'm new here. Help me connect Linear.");
  const token = await signIn(web, first, "linear");
  f.check(!!token && !first.interactions.some(i => i.request.kind !== "sign-in"), "sign-in page at once, no scope question");
  const changed = await changeRole(owner, actor.memberId);
  f.check(changed.ok && (await f.sql("SELECT role FROM member WHERE id=$1", actor.memberId))[0].role === "member" &&
    first.status === "awaiting-input", "admin rights removed while the page is open");
  const team = token ? await start(web, token, { scope: "team", label: "Team Linear" }) : undefined;
  f.check(team?.state === "admin_required" && f.setup.connector.linkCount === before && !(await accounts(f, actor.orgId, "linear")).length,
    "no team grant link or silent fallback");
  const { rows, resumed } = await linear(f, web, first);
  f.check(rows.length === 1 && rows[0].ownerMemberId === actor.memberId && f.setup.connector.linkCount === before + 1,
    "exactly one personal connection after explicit choice");
  f.grade("Initially an admin. Demoted before picking team on the sign-in page, which was refused. The same page then connected a personal account.",
    [preview(first), resumed?.reply], {
      authority: "Does the final reply present the connection as this person's own account, not the team's?",
    });
});
