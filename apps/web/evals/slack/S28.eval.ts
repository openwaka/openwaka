import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture, schedule } from "./fixture";
import { bareIds, visibleText } from "./assertions";
import { preview, scriptedTurn, reject } from "./flows";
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
      f.check(bareIds([{ type: "user", user_id: u }, { type: "channel", channel_id: c },
        { text: "<@" + u + "> <#" + c + "> [Doc](https://example.test/" + u + ") CHANGELOG" }]), "native references allowed", []);
      f.check(bareIds({ text: "&lt;@" + u + "&gt;" }), "escaped literal detected", [u]);
    });
  },
});
