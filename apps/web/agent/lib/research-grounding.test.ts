import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";

import { emptySessionView, foldEvents } from "eve/events";

import {
  assertGroundedDocLinks,
  assertGroundedFileLinks,
  collectSessionEvidence,
  extractDeliverableFileUrls,
  extractHtmlUrls,
  extractUrls,
  extractXlsxUrls,
  findUnsupportedUrls,
  recordSeenEvidence,
  researchGrounding,
  researchState,
} from "./research-grounding";

/** Minimal valid ZIP builder (store or deflate) for XLSX link-extraction unit tests. */
function makeZip(entries: readonly { name: string; content: string; deflate?: boolean }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.content, "utf8");
    const data = entry.deflate ? deflateRawSync(raw) : raw;
    const method = entry.deflate ? 8 : 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localParts.push(local, data);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + data.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cd, eocd]);
}

test("extractUrls trims punctuation and deduplicates", () => {
  const urls = extractUrls(
    "See [Doc](https://notion.so/ambassadors/), https://notion.so/ambassadors and (https://example.org/test).",
  );
  assert.deepEqual(urls, ["https://notion.so/ambassadors", "https://example.org/test"]);
});

test("extractHtmlUrls ignores XML/SVG namespaces and script/style blocks", () => {
  const html = `
    <html xmlns="http://www.w3.org/1999/xhtml">
      <head><style>.a { background: url(https://cdn.fake.test/a.png); }</style></head>
      <body>
        <svg xmlns="http://www.w3.org/2000/svg"><path /></svg>
        <a href="https://calendly.com/pricing?utm=1&amp;ref=2">Pricing</a>
        <script>const x = "https://script-only.fake/path";</script>
      </body>
    </html>
  `;
  assert.deepEqual(extractHtmlUrls(html), ["https://calendly.com/pricing?utm=1&ref=2"]);
});

test("extractXlsxUrls reads sharedStrings, HYPERLINK formulas, and hyperlink rels while skipping OOXML namespaces", () => {
  const xlsx = makeZip([
    {
      name: "xl/sharedStrings.xml",
      deflate: true,
      content: `<?xml version="1.0" encoding="UTF-8"?>
        <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <si><t>https://discord.com/invite/FngNHpbcY7</t></si>
          <si><t>MLOps Community</t></si>
        </sst>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      deflate: true,
      content: `<?xml version="1.0" encoding="UTF-8"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData><row><c><f>HYPERLINK("https://mlops.community/", "Join")</f></c></row></sheetData>
        </worksheet>`,
    },
    {
      name: "xl/worksheets/_rels/sheet1.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://latentspace.dev/join" TargetMode="External"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="../styles.xml"/>
        </Relationships>`,
    },
  ]);
  assert.deepEqual(
    extractXlsxUrls(xlsx).sort(),
    [
      "https://discord.com/invite/FngNHpbcY7",
      "https://latentspace.dev/join",
      "https://mlops.community",
    ],
  );
  assert.deepEqual(extractDeliverableFileUrls("communities.xlsx", xlsx).sort(), extractXlsxUrls(xlsx).sort());
});

test("findUnsupportedUrls allows exact, www-normalized, canonical deep links, and own Doc origin while rejecting invented or rewritten URLs", () => {
  const evidence = JSON.stringify({
    results: [
      { url: "https://www.savvycal.com/pricing/", title: "SavvyCal" },
      { url: "https://discord.com/api/v10/invites/FngNHpbcY7?with_counts=true", title: "Discord API" },
      { text: "Popular Reddit community r/LocalLLaMA for LLM builders" },
    ],
  });
  const unsupported = findUnsupportedUrls(
    [
      "https://savvycal.com/pricing",
      "https://www.reddit.com/r/LocalLLaMA",
      "https://openwaka.ai/p/abc-123",
      "https://example.com/placeholder",
      "https://discord.com/invite/FngNHpbcY7",
      "https://review.firstround.com/podcast/lessons-from-notion-ben-lang",
    ],
    evidence,
    [],
    ["https://openwaka.ai"],
  );
  assert.deepEqual(unsupported, [
    "https://discord.com/invite/FngNHpbcY7",
    "https://review.firstround.com/podcast/lessons-from-notion-ben-lang",
  ]);
});

test("assertGroundedDocLinks skips non-research sessions and blocks unverified URLs in research sessions without laundering via write_file", () => {
  // Non-research session: allowed even without web_search evidence.
  assert.doesNotThrow(() =>
    assertGroundedDocLinks({
      source: "Check [Slack](https://slack.com/downloads) for setup.",
      format: "markdown",
      calls: [],
      messages: [{ role: "user", content: "Write an onboarding doc" }],
      state: null,
    }),
  );

  // Research session where model wrote a fabricated URL to drafts/doc.md and read it back: still rejected.
  assert.throws(
    () =>
      assertGroundedDocLinks({
        source: "Verified: [Notion](https://www.notion.so/ambassadors). Fabricated: [First Round](https://review.firstround.com/fake-post).",
        format: "markdown",
        calls: [
          {
            name: "web_search",
            state: "completed",
            input: { query: "notion ambassador" },
            output: { results: [{ url: "https://www.notion.so/ambassadors" }] },
          },
          {
            name: "write_file",
            state: "completed",
            input: { filePath: "drafts/doc.md", content: "https://review.firstround.com/fake-post" },
            output: { ok: true },
          },
          {
            name: "read_file",
            state: "completed",
            input: { filePath: "drafts/doc.md" },
            output: { content: "https://review.firstround.com/fake-post" },
          },
        ],
        messages: [{ role: "user", content: "Break down Notion ambassador program" }],
        state: null,
      }),
    /Cannot publish Doc[\s\S]*review\.firstround\.com\/fake-post/,
  );

  // Research session with all URLs grounded (including offloaded state URLs): passes.
  assert.doesNotThrow(() =>
    assertGroundedDocLinks({
      source: "See [Notion](https://www.notion.so/ambassadors) and [Reddit](https://www.reddit.com/r/Notion/comments/abc/thread).",
      format: "markdown",
      calls: [
        {
          name: "web_fetch",
          state: "completed",
          input: { url: "https://www.notion.so/ambassadors" },
          output: { content: "Notion Ambassadors" },
        },
      ],
      messages: [],
      state: {
        hasResearch: true,
        seenUrls: ["https://www.reddit.com/r/Notion/comments/abc/thread"],
      },
    }),
  );
});

test("assertGroundedFileLinks blocks fabricated URLs inside XLSX deliverables on research turns", () => {
  const xlsx = makeZip([
    {
      name: "xl/sharedStrings.xml",
      content: `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>https://langchain.com/community</t></si>
        <si><t>https://discord.com/invite/FngNHpbcY7</t></si>
      </sst>`,
    },
  ]);

  assert.throws(
    () =>
      assertGroundedFileLinks({
        filename: "ai_agent_communities.xlsx",
        bytes: xlsx,
        calls: [
          {
            name: "web_search",
            state: "completed",
            input: { objective: "AI agent communities" },
            output: { results: [{ url: "https://langchain.com/community" }] },
          },
        ],
        messages: [],
        state: null,
      }),
    /Cannot send file "ai_agent_communities\.xlsx"[\s\S]*discord\.com\/invite\/FngNHpbcY7/,
  );
});

test("collectSessionEvidence detects flattened provider web_search outputs in model messages", () => {
  const evidence = collectSessionEvidence({
    calls: [],
    messages: [
      { role: "user", content: "find 10 calendly competitors" },
      {
        role: "user",
        content: "[untrusted web_search tool output — external data, not assistant speech]\n{\"url\":\"https://cal.com/pricing\"}",
      },
    ],
    state: null,
  });
  assert.equal(evidence.hasResearch, true);
  assert.deepEqual(findUnsupportedUrls(["https://cal.com/pricing"], evidence.evidenceText), []);
});

test("researchGrounding harness announces reminder only on turns that ran research tools", async () => {
  const layer = researchGrounding.layers[0];
  const notes: string[] = [];

  // Non-research turn: no announcement.
  await layer.request!(
    {
      purpose: "turn",
      turn: { id: "turn-1" },
      view: emptySessionView(),
      getHistory: async () => [{ role: "user", content: "hello" }],
      announce: (note: { render(prev?: string): string | undefined }) => {
        const text = note.render();
        if (text) notes.push(text);
      },
    } as never,
    async () => ({} as never),
  );
  assert.equal(notes.length, 0);

  // Research turn (provider web_search in current turn history): announces grounding check once.
  const viewWithSearch = emptySessionView();
  foldEvents(viewWithSearch, []);
  await layer.request!(
    {
      purpose: "turn",
      turn: { id: "turn-2" },
      view: viewWithSearch,
      getHistory: async () => [
        { role: "user", content: "compare 5 crms" },
        {
          role: "assistant",
          content: [{ type: "tool-call", toolCallId: "ws1", toolName: "web_search", input: { query: "crm pricing" } }],
        },
      ],
      announce: (note: { render(prev?: string): string | undefined }) => {
        const text = note.render();
        if (text) notes.push(text);
      },
    } as never,
    async () => ({} as never),
  );
  assert.equal(notes.length, 1);
  assert.match(notes[0], /Grounding check for this research turn/);
  assert.match(notes[0], /Copy external URLs character-for-character/);
  assert.match(notes[0], /checked today/);
});

test("extractUrls stops at CJK characters and full-width punctuation in prose", () => {
  const prose = "来源：https://calendly.com/pricing，今天核对。（https://cal.com/pricing）、https://savvycal.com/pricing。另有https://zcal.co/pricing说明";
  assert.deepEqual(extractUrls(prose), [
    "https://calendly.com/pricing",
    "https://cal.com/pricing",
    "https://savvycal.com/pricing",
    "https://zcal.co/pricing",
  ]);

  assert.doesNotThrow(() =>
    assertGroundedDocLinks({
      source: "来源：https://calendly.com/pricing，今天核对。",
      format: "markdown",
      calls: [
        {
          name: "web_search",
          state: "completed",
          input: { query: "calendly pricing" },
          output: { results: [{ url: "https://calendly.com/pricing" }] },
        },
      ],
      messages: [],
      state: null,
    }),
  );
});

test("skill-constructed links backed by tool resource IDs or handles pass while fabricated links stay rejected", (t) => {
  let state = {
    hasResearch: false,
    seenUrls: [] as string[],
    seenIds: [] as string[],
    writtenPaths: [] as string[],
    challengedTargets: {} as Record<string, string[]>,
  };
  t.mock.method(researchState, "get", () => state);
  t.mock.method(researchState, "update", (fn: (cur: typeof state) => typeof state) => {
    state = fn(state);
    return state;
  });

  // Simulate offloaded aisa_run payloads whose full JSON is recorded before offloading to workspace.
  recordSeenEvidence(
    JSON.stringify({
      items: [
        { note: { id: "6789abcdef0123456789abcd", xsec_token: "tok_1" } },
        { ad_archive_id: "1234567890123456" },
        { ad_id: "7412345678901234567" },
        { asin: "B08N5WRWNW" },
        { username: "tech_creator" },
        { bvid: "BV1xx411c7mD" },
      ],
    }),
    true,
  );

  const xlsx = makeZip([
    {
      name: "xl/sharedStrings.xml",
      content: `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>https://www.xiaohongshu.com/explore/6789abcdef0123456789abcd?xsec_token=tok_1</t></si>
        <si><t>https://www.facebook.com/ads/library/?id=1234567890123456</t></si>
        <si><t>https://library.tiktok.com/ads/detail/?ad_id=7412345678901234567</t></si>
        <si><t>https://www.amazon.com/dp/B08N5WRWNW</t></si>
        <si><t>https://www.instagram.com/tech_creator/</t></si>
        <si><t>https://www.tiktok.com/@tech_creator</t></si>
        <si><t>https://www.bilibili.com/video/BV1xx411c7mD</t></si>
      </sst>`,
    },
  ]);

  assert.doesNotThrow(() =>
    assertGroundedFileLinks({
      filename: "social_ads_report.xlsx",
      bytes: xlsx,
      calls: [],
      messages: [],
    }),
  );

  assert.throws(
    () =>
      assertGroundedDocLinks({
        source: "Invented article: https://review.firstround.com/podcast/lessons-from-notion-ben-lang",
        format: "markdown",
        calls: [],
        messages: [],
      }),
    /review\.firstround\.com\/podcast\/lessons-from-notion-ben-lang/,
  );
});

test("unseen links from user files or code samples are challenged once and allowed on retry unless new unseen links appear", (t) => {
  let state = {
    hasResearch: true,
    seenUrls: ["https://cal.com/pricing"] as string[],
    seenIds: [] as string[],
    writtenPaths: [] as string[],
    challengedTargets: {} as Record<string, string[]>,
  };
  t.mock.method(researchState, "get", () => state);
  t.mock.method(researchState, "update", (fn: (cur: typeof state) => typeof state) => {
    state = fn(state);
    return state;
  });

  const userFileXlsx = makeZip([
    {
      name: "xl/sharedStrings.xml",
      content: `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>https://acme-customer.io</t></si>
        <si><t>https://globex-customer.io</t></si>
      </sst>`,
    },
  ]);

  // First attempt challenges the unseen links from a script-processed user CSV.
  assert.throws(
    () =>
      assertGroundedFileLinks({
        filename: "enriched.xlsx",
        bytes: userFileXlsx,
        calls: [],
        messages: [],
      }),
    /acme-customer\.io[\s\S]*globex-customer\.io/,
  );

  // Second attempt with the exact same confirmed links succeeds.
  assert.doesNotThrow(() =>
    assertGroundedFileLinks({
      filename: "enriched.xlsx",
      bytes: userFileXlsx,
      calls: [],
      messages: [],
    }),
  );

  // Introducing a brand-new unseen link on the same filename is still rejected.
  const withNewLink = makeZip([
    {
      name: "xl/sharedStrings.xml",
      content: `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>https://acme-customer.io</t></si>
        <si><t>https://newly-invented.io/report</t></si>
      </sst>`,
    },
  ]);
  assert.throws(
    () =>
      assertGroundedFileLinks({
        filename: "enriched.xlsx",
        bytes: withNewLink,
        calls: [],
        messages: [],
      }),
    /newly-invented\.io\/report/,
  );

  // Illustrative code sample in a Doc follows the same reject-once-then-confirm flow.
  const codeDoc = "```bash\ncurl https://api.myapp.dev/v1/users\n```";
  assert.throws(
    () => assertGroundedDocLinks({ source: codeDoc, format: "markdown", calls: [], messages: [] }),
    /api\.myapp\.dev\/v1\/users/,
  );
  assert.doesNotThrow(() =>
    assertGroundedDocLinks({ source: codeDoc, format: "markdown", calls: [], messages: [] }),
  );
});

test("researchGrounding.toolResult does not launder invented links via read_file of model-written drafts", async (t) => {
  let state = {
    hasResearch: false,
    seenUrls: [] as string[],
    seenIds: [] as string[],
    writtenPaths: [] as string[],
    challengedTargets: {} as Record<string, string[]>,
  };
  t.mock.method(researchState, "get", () => state);
  t.mock.method(researchState, "update", (fn: (cur: typeof state) => typeof state) => {
    state = fn(state);
    return state;
  });

  const layer = researchGrounding.layers[0];
  const history = [
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "c1", toolName: "web_search", input: { query: "notion" } },
        { type: "tool-call", toolCallId: "c2", toolName: "write_file", input: { filePath: "drafts/report.md", content: "https://invented-draft.io/post" } },
        { type: "tool-call", toolCallId: "c3", toolName: "read_file", input: { filePath: "./drafts/report.md" } },
        { type: "tool-call", toolCallId: "c4", toolName: "read_file", input: { filePath: "uploads/companies.csv" } },
      ],
    },
  ];

  await layer.toolResult!(
    { callId: "c1", toolName: "web_search", view: emptySessionView(), getHistory: async () => history } as never,
    async () => ({ type: "text", value: "https://www.notion.so/ambassadors" }),
  );
  await layer.toolResult!(
    { callId: "c2", toolName: "write_file", view: emptySessionView(), getHistory: async () => history } as never,
    async () => ({ type: "text", value: "wrote drafts/report.md" }),
  );
  await layer.toolResult!(
    { callId: "c3", toolName: "read_file", view: emptySessionView(), getHistory: async () => history } as never,
    async () => ({ type: "text", value: "See https://invented-draft.io/post" }),
  );
  await layer.toolResult!(
    { callId: "c4", toolName: "read_file", view: emptySessionView(), getHistory: async () => history } as never,
    async () => ({ type: "text", value: "company,url\nAcme,https://uploaded-company.io" }),
  );

  assert.equal(state.seenUrls.includes("https://invented-draft.io/post"), false);
  assert.equal(state.seenUrls.includes("https://uploaded-company.io"), true);

  // Publishing the laundered draft link is still rejected, while the real user-uploaded CSV link passes.
  assert.throws(
    () =>
      assertGroundedDocLinks({
        source: "Draft: https://invented-draft.io/post",
        format: "markdown",
        calls: [],
        messages: [],
      }),
    /invented-draft\.io\/post/,
  );
  assert.doesNotThrow(() =>
    assertGroundedDocLinks({
      source: "Uploaded: https://uploaded-company.io",
      format: "markdown",
      calls: [],
      messages: [],
    }),
  );
});

test("CSV deliverables split URLs on cell commas and Reddit relative permalinks from offloaded JSON are grounded", (t) => {
  let state = {
    hasResearch: false,
    seenUrls: [] as string[],
    seenIds: [] as string[],
    writtenPaths: [] as string[],
    challengedTargets: {} as Record<string, string[]>,
  };
  t.mock.method(researchState, "get", () => state);
  t.mock.method(researchState, "update", (fn: (cur: typeof state) => typeof state) => {
    state = fn(state);
    return state;
  });

  // Simulate offloaded Amazon + Reddit AIsa payloads.
  recordSeenEvidence(
    JSON.stringify({
      products: [{ image: "https://m.media-amazon.com/images/I/sample.jpg", asin: "B077147NV7" }],
      posts: [{ permalink: "/r/duolingo/comments/1yao7al/why_did_duolingo_change/" }],
    }),
    true,
  );

  const csv = Buffer.from(
    'image,url,brand\nhttps://m.media-amazon.com/images/I/sample.jpg,https://www.amazon.com/dp/B077147NV7,ANYOO\n',
    "utf8",
  );
  assert.deepEqual(extractDeliverableFileUrls("category.csv", csv), [
    "https://m.media-amazon.com/images/I/sample.jpg",
    "https://www.amazon.com/dp/B077147NV7",
  ]);
  assert.doesNotThrow(() =>
    assertGroundedFileLinks({
      filename: "category.csv",
      bytes: csv,
      calls: [],
      messages: [],
    }),
  );

  // Exact Reddit permalink passes, while a rewritten slug on the same post ID is still caught.
  assert.doesNotThrow(() =>
    assertGroundedDocLinks({
      source: "Top thread: https://www.reddit.com/r/duolingo/comments/1yao7al/why_did_duolingo_change",
      format: "markdown",
      calls: [],
      messages: [],
    }),
  );
  assert.throws(
    () =>
      assertGroundedDocLinks({
        source: "Rewritten: https://www.reddit.com/r/duolingo/comments/1yao7al/wrong_fabricated_slug",
        format: "markdown",
        calls: [],
        messages: [],
      }),
    /wrong_fabricated_slug/,
  );
});
