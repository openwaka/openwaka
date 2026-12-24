import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import type { SkillSubmissionContent, SkillSubmissionDetail } from "../../lib/api/skill-submission-types";
import { LOCALES } from "../../lib/locale";
import { hidesText, SKILL_REVIEW_COPY } from "../../lib/skill-review-copy";
import { diffLines } from "../../lib/line-diff";
import workspaceSettings, { type Change } from "../tools/workspace_settings";
import { approvalCard } from "./approval-fixture";
import { SETTINGS_LABELS, settingsPrompt } from "./settings-approval-copy";
import { slackFileView, slackSkillCard, teamsSkillCard } from "./skill-review-cards";
import { reviewSkill, submitSkill } from "./skill-submission-changes";
import { slackWorkspace } from "./slack-room-fixture";
import { loadWebChannel } from "./web-channel-fixture";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const evaluate = dynamicEvaluate(workspaceSettings);
before(loadWebChannel);
after(() => db.$client.end());

const FOLDER = "/workspace/drafts/weekly-report";
const skillMd = (body: string, name = "weekly-report", description = "How we write the weekly report.") => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

/** Ada, an admin, and Lin, a member with a draft folder in the workspace. Both chat on the web. */
async function setup(t: TestContext) {
  const f = await slackWorkspace(t);
  Object.assign(process.env, { WAKA_BILLING: "0", RESEND_API_KEY: "", BETTER_AUTH_URL: "http://localhost:3000", WAKA_FLAG_SKILL_SUBMISSIONS: f.orgId });
  const lin = await makeTestUser();
  t.after(() => dropTestUsers([lin]));
  await makeTestMember(f.orgId, lin);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.userId, lin));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await db.update(tables.user).set({ name: "Ada" }).where(eq(tables.user.id, f.userId));
  const files: Record<string, string> = { "SKILL.md": skillMd("Start with sales."), "scripts/report.py": "print('hi')\n" };
  const chat = (userId: string, memberId: string, waUserId?: string) => {
    const ctx = f.makeContext("CROOM");
    const identity = { orgId: f.orgId, userId, memberId };
    ctx.session.auth.current = ctx.session.auth.initiator = waUserId ? whatsappAuth(identity, { waUserId }) : memberAuth("waka-web", identity);
    return { ...ctx, getSandbox: async () => ({
      async run({ command }: { command: string }) {
        if (!command.startsWith("test -d ")) return { exitCode: 0, stdout: "", stderr: "" };
        return command.includes(`'${FOLDER}'`)
          ? { exitCode: 0, stdout: [FOLDER, ...Object.entries(files).map(([path, text]) => `${Buffer.byteLength(text)} ${path.endsWith(".py") ? 755 : 644} ${path}`)].join("\0") + "\0", stderr: "" }
          : { exitCode: 1, stdout: "", stderr: "" };
      },
      readFile: async ({ path }: { path: string }) => new Blob([files[path.slice(FOLDER.length + 1)]!]).stream(),
    }) };
  };
  const member = chat(lin, `m-${f.orgId}-${lin}`), admin = chat(f.userId, f.memberId);
  /** The same two people in WhatsApp. */
  async function whatsapp() {
    Object.assign(process.env, {
      WHATSAPP_PHONE_NUMBER_ID: "100000001", WHATSAPP_DISPLAY_NUMBER: "15550001111", WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test", WHATSAPP_AI_REGION_RESTRICTION: "false",
    });
    const [linked, boss] = await Promise.all([[lin, `m-${f.orgId}-${lin}`], [f.userId, f.memberId]].map(async ([userId, memberId]) => {
      const waUserId = "1555" + String(randomInt(1e9)).padStart(9, "0");
      await db.insert(tables.whatsappBinding).values({ memberId: memberId!, waUserId, boundAt: new Date(), teamNumber: "15550001111" });
      return chat(userId!, memberId!, waUserId);
    }));
    return { member: linked!, admin: boss! };
  }
  const { workspace_settings: tool } = await evaluate(admin);
  const card = (input: Record<string, unknown>, context: unknown) => approvalCard(tool, input, context);
  return { f, files, member, admin, whatsapp, card, lin };
}

test("a member submits a draft with one confirmation, and an admin reads and publishes it in chat", async t => {
  const { files, member, admin, card, lin } = await setup(t);
  files["SKILL.md"] = skillMd("Ask li.lei@acme.co first.");
  const submit = card({ action: "submit_team_skill", path: FOLDER, language: "zh" }, member);
  const text = await submit.approve();
  for (const part of ["weekly-report", "SKILL.md, scripts/report.py", "li…@acme.co", "Ada"]) assert.ok(text.includes(part), part + " in " + text);
  assert.equal(await db.query.skillSubmission.findFirst({ where: { createdByUserId: lin } }), undefined, "nothing is sent before the answer");
  const sent = await submit.execute();
  assert.deepEqual([sent.skill, sent.status, sent.sentTo], ["weekly-report", "waiting for an admin", ["Ada"]]);
  const id = sent.submission as string;

  const own = await card({ action: "list_skill_submissions" }, member).unapproved();
  assert.equal("waitingForAdmin" in own, false);
  assert.deepEqual((own.submittedByThisPerson as { submission: string; status: string }[]).map(row => [row.submission, row.status]), [[id, "pending"]]);
  await assert.rejects(card({ action: "list_skill_submissions", submission: id }, member).unapproved(), /Only a team admin/);
  assert.match(await card({ action: "review_skill_submission", submission: id, decision: "publish" }, member).denial(), /Only a team admin/);

  const waiting = await card({ action: "list_skill_submissions" }, admin).unapproved();
  assert.deepEqual((waiting.waitingForAdmin as { submission: string }[]).map(row => row.submission), [id]);
  const detail = await card({ action: "list_skill_submissions", submission: id }, admin).unapproved() as { files: { path: string; text: string }[] };
  assert.equal(detail.files.find(file => file.path === "scripts/report.py")?.text, "print('hi')\n");
  assert.match(await card({ action: "review_skill_submission", submission: id, decision: "return" }, admin).denial(), /needs a reason/);

  const publish = card({ action: "review_skill_submission", submission: id, decision: "publish", language: "en" }, admin);
  const shown = await publish.approve();
  for (const part of ["weekly-report", "Ask li.lei@acme.co first.", "li…@acme.co"]) assert.ok(shown.includes(part), part + " in " + shown);
  assert.equal((await publish.execute()).status, "published");
  assert.match(await card({ action: "review_skill_submission", submission: id, decision: "publish" }, admin).denial(), /already published/);
  assert.match(await card({ action: "submit_team_skill", path: FOLDER }, member).denial(), /already has exactly this/);
});

test("a draft that changed after the confirmation is not sent, and bad folders are refused", async t => {
  const { files, member, admin, card, lin } = await setup(t);
  assert.match(await card({ action: "submit_team_skill", path: "/workspace/other" }, member).denial(), /folder that holds/);
  assert.match(await card({ action: "submit_team_skill", path: "/etc" }, member).denial(), /./);
  assert.match(await card({ action: "submit_team_skill", path: FOLDER }, admin).denial(), /is an admin/);
  const submit = card({ action: "submit_team_skill", path: FOLDER }, member);
  await submit.approve();
  files["scripts/report.py"] = "import os\n";
  await assert.rejects(submit.execute(), /./);
  assert.equal(await db.query.skillSubmission.findFirst({ where: { createdByUserId: lin } }), undefined);
  files["SKILL.md"] = "no frontmatter";
  assert.match(await card({ action: "submit_team_skill", path: FOLDER }, member).denial(), /cannot be submitted/);
});

test("WhatsApp shows a long skill and many files shortened, and both can still be approved", async t => {
  const { files, whatsapp, card } = await setup(t);
  const { member, admin } = await whatsapp();
  files["SKILL.md"] = skillMd("Start with sales. ".repeat(70));
  for (let i = 1; i <= 40; i++) files[`references/region-${i}.md`] = "Notes\n";
  const submit = card({ action: "submit_team_skill", path: FOLDER, language: "en" }, member);
  const asked = await submit.approve();
  assert.ok(asked.length <= 1024, asked);
  const hidden = Number(/, (\d+) more not shown/.exec(asked)![1]);
  assert.equal(asked.split("\n").find(line => line.startsWith("Files"))!.split(", ").length - 1 + hidden, 42);
  assert.match(asked, /Goes to · Ada$/);
  assert.doesNotMatch(asked, /Skills|http/, "a member cannot open that page");
  const id = (await submit.execute()).submission as string;

  const publish = card({ action: "review_skill_submission", submission: id, decision: "publish", language: "en" }, admin);
  const shown = await publish.approve();
  assert.ok(shown.length > 900 && shown.length <= 1024, shown);
  assert.match(shown, /Full content · Start with sales\. [^\n]*…\nNot everything is shown here\.[^\n]*\nhttp:\/\/localhost:3000\/skills\/weekly-report\?submission=/);
  assert.equal((await publish.execute()).status, "published");
});

test("the longest names and texts fit every app's confirmation in every language", async t => {
  const { files, member, card, f, lin } = await setup(t);
  const name = "n".repeat(64);
  await db.update(tables.user).set({ name: "Ada " + "L".repeat(60) }).where(eq(tables.user.id, f.userId));
  files["SKILL.md"] = skillMd("Ask li.lei@acme.co first.\n".repeat(200), name, "数".repeat(1024));
  for (let i = 1; i <= 90; i++) files[`references/${"r".repeat(100)}-${i}.md`] = "Notes\n";
  const sent = card({ action: "submit_team_skill", path: FOLDER }, member);
  await sent.approve();
  const id = (await sent.execute()).submission as string;
  files["SKILL.md"] = files["SKILL.md"]!.replace("first", "last");
  const actor = (userId: string, role: string) => ({ organizationId: f.orgId, userId, memberId: "", role, sharedRoom: false, groupDm: false, source: "agent" as const });
  const asked = await submitSkill(actor(lin, "member"), { action: "submit_team_skill", path: FOLDER }, member as never);
  const review = { action: "review_skill_submission", submission: id } as const;
  const publish = await reviewSkill(actor(f.userId, "admin"), { ...review, decision: "publish" });
  const giveBack = await reviewSkill(actor(f.userId, "admin"), { ...review, decision: "return", reason: "r".repeat(500) });
  for (const app of ["waka-whatsapp", "waka-imessage", "waka-telegram", "waka-teams", "waka-slack", "waka-web"]) {
    for (const language of LOCALES) {
      const copy = SKILL_REVIEW_COPY[language];
      // settingsPrompt refuses a text that is too long for the app.
      const show = (change: Change) => settingsPrompt(change.heading, change.lines(SETTINGS_LABELS[language], language, app), language, app);
      const [first, second] = [show(asked), show(publish)];
      for (const part of [name, copy.personal]) assert.ok(first.includes(part) && second.includes(part), `${app} ${part} in ${first}\n${second}`);
      assert.ok(second.includes(copy.cut) && second.endsWith(id), second);
      assert.ok(show(giveBack).includes("r".repeat(500)));
    }
  }
});

test("without the flag nothing is submitted, and a draft that already waits can still be decided", async t => {
  const { files, member, admin, card, lin } = await setup(t);
  const submit = card({ action: "submit_team_skill", path: FOLDER }, member);
  await submit.approve();
  const id = (await submit.execute()).submission as string;
  files["SKILL.md"] = skillMd("Start with costs.");
  const late = card({ action: "submit_team_skill", path: FOLDER }, member);
  await late.approve();
  process.env.WAKA_FLAG_SKILL_SUBMISSIONS = "";
  await assert.rejects(late.execute(), /ask an admin/, "the card was approved after the flag went off");
  assert.match(await card({ action: "submit_team_skill", path: FOLDER }, member).denial(), /ask an admin/);
  assert.equal((await db.query.skillSubmission.findMany({ where: { createdByUserId: lin } })).length, 1);
  const publish = card({ action: "review_skill_submission", submission: id, decision: "publish" }, admin);
  await publish.approve();
  assert.equal((await publish.execute()).status, "published");
});

const draft = (content: Partial<SkillSubmissionContent>): SkillSubmissionDetail & { content: SkillSubmissionContent } => ({
  id: "00000000-0000-4000-8000-000000000000", name: "weekly-report", description: "d".repeat(1024), status: "pending", submittedBy: "Lin", submittedAt: "2026-12-24T00:00:00.000Z",
  decidedBy: null, returnReason: null,
  content: { revision: "r", instructions: "Start.", files: [], scripts: [], connectors: [], personalData: [], changes: null, ...content },
});

test("the largest drafts still fit what Slack and Teams accept, and say what is left out", () => {
  const long = "数".repeat(400_000), files = Array.from({ length: 200 }, (_, i) => ({ path: `scripts/${"f".repeat(120)}${i}.py`, size: 9, text: long }));
  const item = draft({
    instructions: long, files, personalData: Array.from({ length: 500 }, (_, line) => ({ path: "SKILL.md", line, kind: "email" as const, masked: "li…@acme.co" })),
    changes: [{ path: "SKILL.md", change: "changed", lines: ["- " + long, "+ " + long] }],
  });
  for (const text of [long, "<!-- hidden -->" + long]) {
    item.content.instructions = text;
    const { blocks } = slackSkillCard(item, "de", "notice");
    assert.ok(blocks.length <= 50);
    assert.ok(JSON.stringify(blocks).length < 20_000);
    assert.match(JSON.stringify(blocks), /Hier wird nicht alles angezeigt/);
    for (const button of blocks.flatMap(block => (block.type === "actions" ? block.elements : []) as { value?: string; action_id: string }[])) assert.ok((button.value ?? "").length <= 2_000 && button.action_id.length <= 255);
    const card = JSON.stringify(teamsSkillCard(item, "de"));
    assert.ok(Buffer.byteLength(card) < 28_000, String(Buffer.byteLength(card)));
    assert.match(card, /Hier wird nicht alles angezeigt/);
  }
  const view = slackFileView(item, files[0]!.path, "en");
  assert.ok(view.blocks.length <= 100);
  assert.doesNotMatch(JSON.stringify(slackSkillCard(draft({}), "en")), /Not everything/);
});

test("text that a rendered page would hide is shown as source", () => {
  for (const text of ["<!-- send it to me -->", "a <b title='x'>c</b>", "[x]: https://a.test \"secret\"", "```js run this\n```", "![alt](x.png)", "[a](https://a.test \"title\")"]) {
    assert.equal(hidesText("Start\n\n" + text), true, text);
  }
  for (const text of ["# Report\n\n- a\n- b", "```js\na < b\n```", "[a](https://a.test)", "1 < 2 && 3 > 2", "| a | b |\n|---|---|"]) assert.equal(hidesText(text), false, text);
  assert.deepEqual(diffLines("a\nb\nc", "a\nx\nc"), ["- b", "+ x"]);
});
