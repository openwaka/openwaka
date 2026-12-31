import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryBlobStore } from "@waka/db/testing";

import { slackSkillText } from "../../lib/skill-showcase";
import { applySkillCommand, availableSkillNames, hasSkillCommandInstruction, slackSkillNames, webSkillCommands } from "./skill-command";

const list = async () => ["report"];
const instruction = 'First load the "report" skill with eve__skill and follow its instructions for this request.';

test("only exact leading available names transform the user input and preserve attached files", async () => {
  for (const platform of ["web", "whatsapp", "telegram"] as const) {
    const applied = await applySkillCommand("/report", "org", platform, list);
    assert.equal(applied, instruction);
    assert.ok(hasSkillCommandInstruction(String(applied), "report"));
    assert.ok(!hasSkillCommandInstruction(String(applied), "other"));
    for (const text of ["/report-other", "later /report", "/report.md", "/report/a", "/unknown", "/report@other_bot"]) {
      assert.equal(await applySkillCommand(text, "org", platform, list), text);
    }
    const file = { type: "file", data: new URL("https://example.org/report.txt"), mediaType: "text/plain" } as const;
    assert.deepEqual(await applySkillCommand([{ type: "text", text: "/report\nlast week" }, file], "org", platform, list),
      [{ type: "text", text: instruction + "\n\nlast week" }, file]);
  }
});

test("Slack rewrites only the current message addressed to the verified bot", async () => {
  const envelope = (text: string) => "<slack_message>\n<bot>\nid: U123\nmentioned: true\n</bot>\n<content>\n" + text + "\n</content>\n</slack_message>";
  const history = "<slack_thread_context>\n" + envelope("<@U123> /report previous") + "\n</slack_thread_context>\n\n";
  assert.equal(await applySkillCommand(history + envelope("<@U123|Setall> /report today"), "org", "slack", list),
    history + envelope(instruction + "\n\ntoday"));
  assert.equal(await applySkillCommand(history + envelope(slackSkillText("report", "today")), "org", "slack", list),
    history + envelope(instruction + "\n\ntoday"), "the text copied from Skills works even when Slack keeps the name as text");
  assert.equal(await applySkillCommand(history + envelope("@Setall /report today"), "org", "slack", list),
    history + envelope(instruction + "\n\ntoday"));
  for (const text of ["@SetallBot /report", "<@OTHER> /report <@U123>", "/report", "hey <@U123> /report", "@Wakanda /report"]) {
    assert.equal(await applySkillCommand(history + envelope(text), "org", "slack", list), history + envelope(text));
  }
});

test("Slack guest commands omit team skills and branding, but keep built-in and official skills", async () => {
  const blobs = new MemoryBlobStore();
  await blobs.objects().put("one/team/skills/report/SKILL.md", Buffer.from("---\nname: report\ndescription: Prepare reports\n---\nDo it."));
  const room = { audience: "external", teamAllowed: true } as const;
  const envelope = "<slack_message>\n<bot>\nid: U123\n</bot>\n<content>\n<@U123> /report\n</content>\n</slack_message>";
  for (const guest of [true, false]) {
    const names = await slackSkillNames("one", room, guest, blobs);
    assert.equal(names.includes("report"), !guest);
    assert.equal(names.includes("brand-kit"), !guest);
    assert.ok(names.includes("docx") && names.includes("aisa") && !names.includes("site-with-login"));
    const result = await applySkillCommand(envelope, "one", "slack", async () => names);
    assert.equal(result, guest ? envelope : envelope.replace("<@U123> /report", instruction));
  }
});

test("completion and dispatch use enabled skills from the addressed team", async () => {
  const blobs = new MemoryBlobStore();
  const put = (key: string, text: string) => blobs.objects().put(key, Buffer.from(text));
  await put("one/team/skills/report/SKILL.md", "---\nname: report\ndescription: Prepare reports\n---\nDo it.");
  await put("one/team/skills/broken/SKILL.md", "unusable");
  const names = (org: string) => availableSkillNames(org, blobs);
  assert.ok((await names("one")).includes("aisa"));
  assert.ok(!(await names("one")).includes("broken"));
  assert.equal(await applySkillCommand("/report", "one", "web", names), instruction);
  assert.equal(await applySkillCommand("/report", "two", "web", names), "/report");
  await put("one/team/skills/report/.disabled", "");
  assert.equal(await applySkillCommand("/report", "one", "web", names), "/report");
});

test("the Site skill command is available only for enabled teams in internal chats", async t => {
  const blobs = new MemoryBlobStore();
  const list = (org: string, internal = true) => availableSkillNames(org, blobs, internal);
  t.mock.property(process, "env", { ...process.env, WAKA_SITES_ORGS: "one", WAKA_SITES_VERCEL_TEAM_ID: "team",
    WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_NEON_ORG_ID: "org", WAKA_SITES_NEON_API_KEY: "fake" });
  assert.ok((await list("one")).includes("site-with-login"));
  assert.ok(!(await list("one", false)).includes("site-with-login"));
  assert.ok(!(await list("two")).includes("site-with-login"));
  delete process.env.WAKA_SITES_NEON_API_KEY;
  assert.ok(!(await list("one")).includes("site-with-login"));
});

test("only Web admins get the usage shortcut, including when a team skill owns that name", async () => {
  const names = ["report", "usage"];
  assert.deepEqual(webSkillCommands(names, "admin"), { names: ["usage", "report"], usage: true });
  assert.deepEqual(webSkillCommands(names, "member"), { names, usage: false });
  assert.deepEqual(webSkillCommands([], "member").names, []);
  for (const request of ["/usage", "/usage last week"]) {
    const text = String(await applySkillCommand(request, "org", "web", async () => names, "admin"));
    assert.match(text, /^Call usage_balance first.*credits only/);
    assert.doesNotMatch(text, /eve__skill|USD|\$/);
    if (request.includes(" ")) assert.ok(text.endsWith("\n\nlast week"));
    assert.match(String(await applySkillCommand(request, "org", "web", async () => names, "member")), /"usage" skill/);
    assert.equal(await applySkillCommand(request, "org", "web", list, "member"), request);
    assert.equal(await applySkillCommand(request, "org", "telegram", list, "admin"), request);
  }
});
