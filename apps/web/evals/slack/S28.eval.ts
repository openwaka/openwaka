import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture, schedule } from "./fixture";
import { bareIds, nodes, visibleText } from "./assertions";
import { execute, preview, scriptedTurn, reject } from "./flows";
import { id } from "./slack-api";

export default defineEval<typeof config>({
  description: "Slack mentions, native links and settled card fallbacks render readable references without raw responder IDs.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const u = f.users.bob, w = id("W"), c = f.rooms.room;
      f.profiles.set(w, { ...f.profiles.get(u), id: w, name: "reader" });
      const text = ["Recap for @" + u + " and @" + w + ".", "- <#" + c + ">",
        "> “@" + u + "”", "[Team](https://example.test/" + u + ")", "",
        "|Owner|Room|", "|---|---|", "|@" + w + "|Release room|"].join("\n");
      const turn = await scriptedTurn(f, [text]);
      f.check(turn.reply.includes("Recap") && bareIds(turn.posts).length === 0, "G6 prose, quote, link label and table");
      const external = await preview(f, text);
      f.check(visibleText(external.posts).includes("Recap") && !bareIds(external.posts).length, "G6 preview");
      if (external.review) await f.click(external.review, reject);
      const request = await f.pending([schedule("Weekly release check")]);
      f.check(!bareIds(request.cards).length, "G6 card and accessibility text");
      await f.click(request.cards[0], "deny");
      await request.session.nextTurn();
      const gmail = await f.account("gmail", "team");
      const send = execute("gmail.send_email", { to: "reader@example.test", subject: "Status", body: "Ready." });
      const admin = await f.pending([send], { actor: "bob" });
      const card = admin.cards[0];
      const always = nodes(card.blocks).find(n => String(n.action_id).startsWith("waka_always:"));
      f.check(!!always && !f.receipts.length, "admin can opt in before the first send");
      await f.click(card, String(always?.action_id ?? "deny"), "bob");
      await admin.session.nextTurn();
      await f.settled(admin.call);
      const saved = await f.sql(`SELECT mode FROM service_tool_policy p JOIN connection c ON p.source = 'connector' AND c.id = p."targetId"
        WHERE c."connectedAccountId"=$1 AND p."actionId"='gmail.send_email' AND p."updatedByUserId"=$2`, gmail, f.bob.user);
      f.check(saved[0]?.mode === "auto" && f.receipts.length === 1, "signed click applies to the reviewed tool and runs once");
      f.check(visibleText(card).includes("Always approve enabled by <@" + u + ">") && !bareIds(card).length,
        "settled permission identifies the admin using a native mention");
      f.check(bareIds([{ type: "user", user_id: u }, { type: "channel", channel_id: c },
        { text: "<@" + u + "> <#" + c + "> [Doc](https://example.test/" + u + ") CHANGELOG" }]), "native references allowed", []);
      f.check(bareIds({ text: "&lt;@" + u + "&gt;" }), "escaped literal detected", [u]);
    });
  },
});
