import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryBlobStore } from "@waka/db/testing";

import { applySkillCommand, availableSkillNames, hasSkillCommandInstruction, webSkillCommands } from "./skill-command";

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
  assert.equal(await applySkillCommand(history + envelope("<@U123|OpenWaka> /report today"), "org", "slack", list),
    history + envelope(instruction + "\n\ntoday"));
  for (const text of ["<@OTHER> /report <@U123>", "/report", "hey <@U123> /report"]) {
    assert.equal(await applySkillCommand(history + envelope(text), "org", "slack", list), history + envelope(text));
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
