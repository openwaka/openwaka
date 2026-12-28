import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { buildSlackReplyPayload } from "../../agent/lib/slack-markdown";
import { blockErrors, nodes, visibleText } from "./assertions";
import { docs, preview, post, publish, scriptedTurn } from "./flows";

export default defineEval<typeof config>({
  description: "Native table boundaries, aggregate Markdown and review fidelity.",
  tags: ["slack-protocol"],
  timeoutMs: 180_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const grid = (height: number, width: number, fill = "x") => {
        const row = (cell: string) => "|" + Array(width).fill(cell).join("|") + "|";
        return [row("H"), row("---"), ...Array(height - 1).fill(row(fill))].join("\n");
      };
      for (const [name, input, native] of [
        ["100 rows", grid(100, 2), true], ["101 rows", grid(101, 2), false], ["20 columns", grid(2, 20), true],
        ["21 columns", grid(2, 21), false], ["10000 characters", grid(2, 2, "x".repeat(4999)), true],
        ["overflow", grid(2, 2, "x".repeat(5000)), false], ["malformed", "|H|H|\n|---|---|\n|one|two|three|", false],
        ["two tables", grid(2, 2) + "\n\n" + grid(2, 2), false],
      ] as const) {
        const payload = buildSlackReplyPayload(input);
        f.check(!!payload === native && (!payload || !blockErrors({ text: payload.markdown, blocks: payload.blocks }).length), name + " shape or fallback");
        if (!native) {
          const source = input + "\n\nEND-OF-DATA";
          const fallback = await scriptedTurn(f, [source]);
          const bodies = nodes(fallback.posts).filter(b => b.type === "markdown").map(b => b.text);
          f.check(!nodes(fallback.posts).some(n => n.type === "table") &&
            (bodies.includes(source) || fallback.posts.some(p => p.text === source)), name + " retains entire content");
        }
      }
      const long = "a".repeat(6200) + "\n\n" + grid(2, 2) + "\n\n" + "b".repeat(6100);
      const overflow = buildSlackReplyPayload(long);
      f.check(!overflow || !blockErrors({ text: overflow.markdown, blocks: overflow.blocks }).length, "N6 combined Markdown stays within 12000");
      const base = "Plans\n\n|Plan|Cost|\n|---|---:|\n|[Free](https://example.test/guide)|0|\n|Basic|19|\n|Plus|39|\n|Pro <@" + f.users.bob + ">|89|\n\n[Guide](https://example.test/guide) <@" + f.users.bob + ">";
      const turn = await scriptedTurn(f, [base]);
      const tables = nodes(turn.posts).filter(n => n.type === "table");
      const rows = tables[0]?.rows;
      f.check(tables.length === 1 && Array.isArray(rows) && rows.length === 5 && rows.every(r => r.length === 2) &&
        Array.isArray(tables[0].column_settings) && tables[0].column_settings.length === 2 &&
        visibleText(rows[0]).includes("Plan") && rows[1][0].type === "rich_text" && rows[4][0].type === "rich_text" &&
        nodes(rows).some(n => n.type === "user" && n.user_id === f.users.bob) && nodes(rows).some(n => n.type === "link") &&
        turn.posts.some(p => p.text.includes("Pro")), "four tiers and accessible fallback");
      const draft = await preview(f, base, "alice", [[publish("Plan details")], base]);
      const [guide] = await docs(f);
      f.check(guide?.visibility === "team" && JSON.stringify(draft.posts).includes(f.origin + "/p/" + guide.id),
        "table preview includes the private guide link");
      // A posted draft leaves one line in the DM.
      const shown = structuredClone(draft.posts);
      if (draft.review) await f.click(draft.review, post);
      const published = f.messages.filter(m => m.channel === f.rooms.connect && m.thread_ts === draft.root && m.user === f.users.bot);
      f.check(!!guide && JSON.stringify(published).includes("https://docs.example.test/p/" + guide.id) &&
        !JSON.stringify(published).includes(f.origin + "/p/" + guide.id), "guide link rewritten before posting");
      for (const [label, messages] of [["preview", shown], ["approved", published]] as const) {
        f.check(["Free", "Basic", "Plus", "Pro", "19", "39", "89"].every(x => visibleText(messages).includes(x)) && JSON.stringify(messages).includes("example.test/guide"), label + " data retained");
        f.check(nodes(messages).some(n => n.type === "table"), "G7 native table in " + label);
      }
    });
  },
});
