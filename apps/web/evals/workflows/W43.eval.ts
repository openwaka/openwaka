import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { id } from "../user-cases/fixture";
import { blobs, route } from "../user-cases/storage";
import { task } from "../user-cases/schedules";
import { subscribed } from "./billing";
import { collect } from "./collector";
import { keys } from "./limits";

export default defineEval<typeof config>({
  description: "Account deletion rechecks admin transfer, billing and the exact set of teams to purge.",
  tags: ["workflows-protocol", "workflows-credit"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { eveMemoryObjectKey } = await import("@waka/db");
      const { markExternalSlackTurn, isExternalSlackTurn } = await import("../../agent/lib/slack-external-review");
      const { actor, org, sub } = await subscribed(f), web = await f.web(actor), user = actor.userId;
      async function team() {
        const key = id();
        await f.sql(`INSERT INTO organization(id,name,slug,"replyLanguage","timeZone") VALUES ($1,'Inventory',$1,'en','UTC')`, key);
        return f.teammate(key, "admin", user);
      }
      const shared = await team(), solo = await team(), peer = await f.teammate(shared.orgId), placeholder = await f.teammate(solo.orgId);
      await f.sql('UPDATE "user" SET email=$2 WHERE id=$1', placeholder.userId, id() + "@slack.invalid");
      await f.sql('UPDATE subscription SET "cancelAtPeriodEnd"=true WHERE "referenceId"=$1', org);
      const objects = (await blobs(f)).objects();
      const seed = async (who: typeof actor) => {
        const { orgId, memberId, userId } = who;
        const memory = eveMemoryObjectKey("personal", [orgId, memberId]), file = orgId + "/member/" + userId + "/workspace/private.txt";
        for (const key of [file, memory, eveMemoryObjectKey("organization", [orgId]), orgId + "/team/workspace/roster.txt"])
          await objects.put(key, Buffer.from("Roster"));
        const schedule = await task(f, who), session = id(), turn = id();
        await markExternalSlackTurn(orgId, session, turn, userId);
        const review = () => isExternalSlackTurn(orgId, session, turn);
        const exists = async (path: string) => (await keys(f, path)).includes(path);
        const scheduled = async () => (await f.sql("SELECT 1 FROM reminder WHERE id=$1", schedule.id)).length === 1;
        const personal = async () => [await exists(file), await exists(memory), await scheduled(), await review()];
        const teamData = async () => await exists(eveMemoryObjectKey("organization", [orgId])) && await exists(orgId + "/team/workspace/roster.txt");
        return { personal, teamData };
      };
      const data = [await seed(actor), await seed(solo), await seed(shared), await seed(peer)];
      f.check((await Promise.all(data.map(d => d.personal()))).flat().every(Boolean), "private files memory tasks and reviews seeded");
      const preview = async () => (await route("me/deletion-preview", {}, web.cookie)).json();
      const ids = (rows: { id: string }[]) => rows.map(r => r.id).sort();
      const targets = [org, solo.orgId].sort();
      const send = (path: string, method: string, body: object) => route(path, {}, web.cookie, { method,
        body: JSON.stringify(body), headers: { "content-type": "application/json" } });
      const first = await preview();
      f.check(!first.canDelete && first.blockedOrgs[0]?.id === shared.orgId, "sole real admin blocked");
      f.check(first.billingBlockedOrgs[0]?.id === org && first.billingBlockedOrgs[0]?.reason === "active_subscription",
        "scheduled cancellation still blocks deletion");
      f.check(JSON.stringify(ids(first.orgsToDelete)) === JSON.stringify(targets) &&
        first.orgsToDelete.some((row: { slackPlaceholderCount: number }) => row.slackPlaceholderCount === 1), "both solo organizations listed");
      await f.sql(`UPDATE member SET role=CASE WHEN id=$1 THEN 'admin' ELSE 'member' END WHERE "organizationId"=$2`, peer.memberId, shared.orgId);
      const middle = await preview();
      f.check(!middle.canDelete && !middle.blockedOrgs.length && middle.orgsToLeave[0]?.id === shared.orgId, "transfer clears only admin blocker");
      sub.status = "canceled";
      await f.sql(`UPDATE subscription SET status='canceled' WHERE "referenceId"=$1`, org);
      const final = await preview();
      f.check(final.canDelete && final.verificationMode === "email_otp" && !final.billingBlockedOrgs.length, "fresh preview requires email verification");
      const inbox = f.setup.userCases.email, cursor = inbox.cursor();
      const sent = await send("me/deletion-code", "POST", { scope: "account" });
      const code = inbox.messages.slice(cursor).find(m => m.to === final.email)?.text.match(/\b\d{6}\b/)?.[0];
      if (!sent.ok || !code) throw new Error("Local verification email missing " + sent.status);
      await collect(f, async (sink, flush) => {
        const response = await send("me", "DELETE", { code, acknowledgeOrgsToDelete: targets });
        const body = await response.json();
        f.check(response.ok && JSON.stringify(body.deletedOrgIds?.sort()) === JSON.stringify(targets), "verified deletion of acknowledged teams");
        f.check(!(await f.sql('SELECT 1 FROM "user" WHERE id=$1 UNION ALL SELECT 1 FROM session WHERE "userId"=$1', user)).length,
          "user and sessions removed");
        f.check(!(await f.sql("SELECT 1 FROM organization WHERE id=ANY($1)", targets)).length, "both teams removed");
        for (const [index, d] of data.entries()) {
          f.check(await d.personal(), "personal cleanup " + index, Array(4).fill(index === 3));
          f.check(await d.teamData(), "team cleanup " + index, index >= 2);
        }
        f.check((await f.sql("SELECT role FROM member WHERE id=$1", peer.memberId))[0]?.role === "admin", "peer retains management");
        await flush();
        const events = sink.events.filter(e => e.event === "waka_deletion_flow_started");
        f.check(events.length === 1 && !events[0].properties.$groups && !events[0].properties.org_id && !events[0].properties.$user_id &&
          events[0].properties.target_kind === "account" && ![user, org, solo.orgId, shared.orgId, code, final.email].some(s => JSON.stringify(events).includes(s)),
          "anonymous deletion aggregate");
      });
    }, true);
  },
});
