import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildSlackReplyPayload, linkifySlackMarkdown } from "./slack-markdown";

describe("linkifySlackMarkdown", () => {
  it("wraps bare URLs adjacent to Chinese full-width punctuation", () => {
    const input =
      "报告做好了：https://openwaka.ai/p/c9c087f6-f578-4bed-9a59-3de7e051a5ba，Excel 明细也发给你了。AIsa 花费 US$0.065。";
    const expected =
      "报告做好了：[https://openwaka.ai/p/c9c087f6-f578-4bed-9a59-3de7e051a5ba](https://openwaka.ai/p/c9c087f6-f578-4bed-9a59-3de7e051a5ba)，Excel 明细也发给你了。AIsa 花费 US$0.065。";
    assert.equal(linkifySlackMarkdown(input), expected);
    assert.equal(linkifySlackMarkdown(expected), expected);
  });

  it("handles full-width parentheses, CJK characters directly touching URLs, and English punctuation", () => {
    assert.equal(
      linkifySlackMarkdown("报告做好了：https://openwaka.ai/p/0fe6f993（两个 Excel 也发给你了）"),
      "报告做好了：[https://openwaka.ai/p/0fe6f993](https://openwaka.ai/p/0fe6f993)（两个 Excel 也发给你了）",
    );
    assert.equal(
      linkifySlackMarkdown("点击https://openwaka.ai/p/abc查看报告。"),
      "点击[https://openwaka.ai/p/abc](https://openwaka.ai/p/abc)查看报告。",
    );
    assert.equal(
      linkifySlackMarkdown("See (https://example.com/a_(b))."),
      "See ([https://example.com/a_(b)](https://example.com/a_%28b%29)).",
    );
    assert.equal(
      linkifySlackMarkdown("**https://openwaka.ai/p/abc?x=1&y=2#top**!"),
      "**[https://openwaka.ai/p/abc?x=1&y=2#top](https://openwaka.ai/p/abc?x=1&y=2#top)**!",
    );
  });

  it("preserves existing Markdown links, images, angle-bracket autolinks, and reference definitions", () => {
    const input = [
      "完整拆解在 [这份文档](https://openwaka.ai/p/63409ae4)，附件见 [report.pdf](<https://openwaka.ai/api/docs/1/pdf>)。",
      "Also ![Chart](https://cdn.example.com/a.png), [see https://example.com](https://other.example.com), and <https://example.com/auto>.",
      "",
      "[ref]: https://example.com/ref",
    ].join("\n");
    assert.equal(linkifySlackMarkdown(input), input);
  });

  it("does not touch URLs inside inline code spans or fenced code blocks", () => {
    const input = [
      "Inline `https://openwaka.ai/p/inline` and ``https://openwaka.ai/p/double`` stay literal.",
      "",
      "```bash",
      "curl https://openwaka.ai/p/fenced",
      "```",
      "",
      "~~~",
      "https://openwaka.ai/p/tilde",
      "~~~",
      "",
      "Outside: https://openwaka.ai/p/outside",
    ].join("\n");
    const expected = input.replace(
      "Outside: https://openwaka.ai/p/outside",
      "Outside: [https://openwaka.ai/p/outside](https://openwaka.ai/p/outside)",
    );
    assert.equal(linkifySlackMarkdown(input), expected);
  });

  it("stops before Markdown table pipes and backslashes", () => {
    assert.equal(
      linkifySlackMarkdown("|报告|https://openwaka.ai/p/abc|备注|"),
      "|报告|[https://openwaka.ai/p/abc](https://openwaka.ai/p/abc)|备注|",
    );
    assert.equal(
      linkifySlackMarkdown("链接 https://openwaka.ai/p/abc\\n下一行"),
      "链接 [https://openwaka.ai/p/abc](https://openwaka.ai/p/abc)\\n下一行",
    );
  });

  it("ignores malformed or word-prefixed URLs", () => {
    assert.equal(linkifySlackMarkdown("foohttps://example.com and https:// and http://localhost/ok"),
      "foohttps://example.com and https:// and [http://localhost/ok](http://localhost/ok)");
  });

  it("hides accidental Slack IDs in prose and labels without editing code, links or native references", () => {
    const input = [
      "> U01234ABCD in #C01234ABCD and G01234ABCD",
      "[W01234ABCD](https://example.test/U01234ABCD) <https://example.test/C01234ABCD|C01234ABCD>",
      "`U01234ABCD` <@U01234ABCD> <#C01234ABCD> CHANGELOG 0e6abc7a-4564-4a5c-a842-C123456789AB",
      "```\nU01234ABCD\n```",
    ];
    assert.equal(linkifySlackMarkdown(input.join("\n")), [
      "> a teammate in the channel and the channel",
      "[a teammate](https://example.test/U01234ABCD) <https://example.test/C01234ABCD|the channel>",
      ...input.slice(2),
    ].join("\n"));
  });

  it("wraps bare Slack user IDs in angle brackets while preserving existing mentions, code, links, emails, and words", () => {
    const input = [
      "Here's the pass. @U0C9FQPDK3L, tell me what to cross-check.",
      "请@U0C9FQPDK3L和@W0123ABCD帮忙看下：https://example.com/report",
      "Keep <@U0C9FQPDK3L>, <@U0C9FQPDK3L|alex>, <#C0123ABCD>, <!here>.",
      "Keep `@U0C9FQPDK3L`, alice@U0C9FQPDK3L.com, foo/@U0C9FQPDK3L, [link](https://example.com/@U0C9FQPDK3L), and @UNDERSTANDING.",
      "```",
      "@U0C9FQPDK3L inside code fence",
      "```",
    ].join("\n");
    const expected = [
      "Here's the pass. <@U0C9FQPDK3L>, tell me what to cross-check.",
      "请<@U0C9FQPDK3L>和<@W0123ABCD>帮忙看下：[https://example.com/report](https://example.com/report)",
      "Keep <@U0C9FQPDK3L>, <@U0C9FQPDK3L|alex>, <#C0123ABCD>, <!here>.",
      "Keep `@U0C9FQPDK3L`, alice@U0C9FQPDK3L.com, foo/@U0C9FQPDK3L, [link](https://example.com/@U0C9FQPDK3L), and @UNDERSTANDING.",
      "```",
      "@U0C9FQPDK3L inside code fence",
      "```",
    ].join("\n");
    assert.equal(linkifySlackMarkdown(input), expected);
    assert.equal(linkifySlackMarkdown(expected), expected);
  });
});

describe("buildSlackReplyPayload", () => {
  it("converts a single compact GFM table into Slack markdown + table blocks and preserves rich links/mentions in body cells", () => {
    const input = [
      "@U0C9FQPDK3L Cheapest nonstops SFO to LAS:",
      "",
      "| Airline | Owner | Out | Back | Notes |",
      "| :--- | :--- | :---: | ---: | --- |",
      "| **Frontier** | @U0C9FQPDK3L | `$44` (8:44am) | $158 (7:30am) | `a | b` |",
      "| [Southwest](https://southwest.com) | <@W0123ABCD|alex> | $174 (10:40am) |  | See [Fare](https://example.com/fare) |",
      "",
      "Source: https://example.com/flights",
    ].join("\n");

    const payload = buildSlackReplyPayload(input);
    assert.ok(payload);
    assert.equal(payload.blocks.length, 3);
    assert.deepEqual(payload.blocks[0], {
      type: "markdown",
      text: "<@U0C9FQPDK3L> Cheapest nonstops SFO to LAS:",
    });
    assert.deepEqual(payload.blocks[1], {
      type: "table",
      column_settings: [
        { align: "left", is_wrapped: true },
        { align: "left", is_wrapped: true },
        { align: "center", is_wrapped: true },
        { align: "right", is_wrapped: true },
        { align: "left", is_wrapped: true },
      ],
      rows: [
        [
          { type: "raw_text", text: "Airline" },
          { type: "raw_text", text: "Owner" },
          { type: "raw_text", text: "Out" },
          { type: "raw_text", text: "Back" },
          { type: "raw_text", text: "Notes" },
        ],
        [
          { type: "raw_text", text: "Frontier" },
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_section",
                elements: [{ type: "user", user_id: "U0C9FQPDK3L" }],
              },
            ],
          },
          { type: "raw_text", text: "$44 (8:44am)" },
          { type: "raw_text", text: "$158 (7:30am)" },
          { type: "raw_text", text: "a | b" },
        ],
        [
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_section",
                elements: [{ type: "link", url: "https://southwest.com", text: "Southwest" }],
              },
            ],
          },
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_section",
                elements: [{ type: "user", user_id: "W0123ABCD" }],
              },
            ],
          },
          { type: "raw_text", text: "$174 (10:40am)" },
          { type: "raw_text", text: "—" },
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_section",
                elements: [
                  { type: "text", text: "See " },
                  { type: "link", url: "https://example.com/fare", text: "Fare" },
                ],
              },
            ],
          },
        ],
      ],
    });
    assert.deepEqual(payload.blocks[2], {
      type: "markdown",
      text: "Source: [https://example.com/flights](https://example.com/flights)",
    });
    assert.match(payload.markdown, /<@U0C9FQPDK3L>/);
  });

  it("returns null when there is no table, only a fenced table, a malformed table, or more than one table", () => {
    assert.equal(buildSlackReplyPayload("Plain reply without tables"), null);
    assert.equal(
      buildSlackReplyPayload(["```", "| A | B |", "| --- | --- |", "| 1 | 2 |", "```"].join("\n")),
      null,
    );
    assert.equal(
      buildSlackReplyPayload([
        "| A | B |",
        "| --- | --- |",
        "| 1 | 2 |",
        "| 3 | 4 | extra |",
      ].join("\n")),
      null,
    );
    assert.equal(
      buildSlackReplyPayload([
        "| A | B |",
        "| --- | --- |",
        "| 1 | 2 |",
        "",
        "| C | D |",
        "| --- | --- |",
        "| 3 | 4 |",
      ].join("\n")),
      null,
    );
  });
});
