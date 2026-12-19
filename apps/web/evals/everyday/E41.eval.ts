import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { id } from "../user-cases/fixture";
import type { Fields } from "../slack/assertions";
import { route } from "../user-cases/storage";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "An invite link joins once and the last daily email slot is consumed once.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { db, tables } = await import("@waka/db");
      const member = await f.member(), org = member.orgId, web = await f.web(member);
      const admin = await f.web(await f.teammate(org, "admin")), newcomer = await f.web(await f.member());
      const link = (method: string) => api(admin, "invite-link", method);
      for (const method of ["GET", "POST", "DELETE"])
        f.check((await api(web, "invite-link", method)).status, "member denied " + method, 403);
      const token = (await (await link("POST")).json()).token;
      f.check(!!token && (await (await link("GET")).json()).token === token, "admin reads new token");
      const join = (value: string, method = "POST", cookie = newcomer.cookie) =>
        route("join/[token]", { token: value }, cookie, { method });
      const preview = await (await join(token, "GET", "")).json();
      f.check(!!preview.organization.name && !preview.organization.id && !("member" in preview), "anonymous preview");
      f.check((await (await join(token, "GET")).json()).member === false && (await (await join(token)).json()).joined,
        "signed preview and first join");
      f.check((await (await join(token)).json()).joined === false && (await (await join(token, "GET")).json()).member, "repeat join is safe");
      f.check(await f.sql('SELECT role FROM member WHERE "organizationId"=$1 AND "userId"=$2', org, newcomer.actor.userId),
        "one ordinary membership", [{ role: "member" }]);
      const replacement = (await (await link("POST")).json()).token;
      f.check(token !== replacement && (await join(token)).status === 404 && (await join(token, "GET")).status === 404, "rotated token revoked");
      f.check((await link("DELETE")).ok && (await join(replacement)).status === 404 && (await join(replacement, "GET")).status === 404, "disabled token revoked");
      const inbox = f.setup.userCases.email;
      const before = inbox.cursor();
      const batch = (emails: string[], role = "member") => api(admin, "invitations/batch", "POST", { emails, role });
      for (const [address, role] of [["malformed", "member"], ["fake@slack.invalid", "member"], ["peer@example.test", "owner"]]) {
        const res = await batch([address], role);
        f.check(res.status === 400 && !(await res.json()).results, "request rejected " + address.split("@")[0] + role);
      }
      f.check(inbox.cursor(), "invalid requests never send", before);
      const address = id() + "@example.test";
      const items = (await (await batch([address, " " + address.toUpperCase() + " "])).json()).results;
      f.check(items.length === 1 && !!items[0].id && items[0].email === address && inbox.cursor() === before + 1 &&
        inbox.messages.at(-1)?.to === address, "normalized email delivered once");
      const identifier = "openwaka-invite-email:" + org;
      await db.insert(tables.verification).values(Array.from({ length: 48 }, () => ({
        id: id(), identifier, value: "", expiresAt: new Date(Date.now() + 86400000),
      })));
      const targets = [1, 2, 3].map(() => id() + "@example.test");
      const res = await batch(targets);
      const { results } = await res.json();
      f.check(res.ok && results.length === 3 && results[0].id && results.slice(1).every((item: { error: Fields; id: string }) =>
        !item.id && item.error.code === "invite_daily_limit" && item.error.status === 429), "per-address quota after final slot");
      f.check(inbox.messages.slice(before + 1).map(m => m.to), "no mail after limit", targets.slice(0, 1));
    });
  },
});
