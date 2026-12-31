import assert from "node:assert/strict";
import { test } from "node:test";
import { directorySkills, findSkills } from "./skill-directory";

const name = "amazon-category-report";
const skills = [{ name, description: "Team notes", paths: ["SKILL.md", "sales/Q4.csv"], files: 2, enabled: false, updatedAt: "" }];
const managed = [{ name, description: "Marketplace data", files: ["SKILL.md", "sales/Q4.csv"], enabled: true, shadowed: false }];
const list = { skills, managed, recent: [{ name, count: 3 }] };
const installed = [{ name: "finance", id: "1", enabled: true, skills: [{ name, description: "Track revenue" }] }];

test("only admins see the known team reads, even when all three sources use the same name", () => {
  const { team, plugins, managed } = directorySkills(list, installed, "en", true);
  assert.deepEqual([team[0]?.reads, plugins[0]?.reads, managed[0]?.reads], [3, undefined, undefined]);
  assert.equal(team[0]?.enabled, false);
  assert.equal(directorySkills(list, installed, "en", false).team[0]?.reads, undefined);
  assert.equal(directorySkills({ ...list, recent: [] }, [], "en", true).team[0]?.reads, undefined);
  assert.equal(findSkills(plugins, "Finance")[0]?.plugin?.id, "1");
});

test("file hits retain their source and path without listing unrelated files on a title match", () => {
  const { team, managed } = directorySkills(list, [], "zh", true);
  const matches = findSkills([...team, ...managed], " q4.CSV ");
  assert.deepEqual(matches.map(item => [item.card?.source, item.paths]), [[undefined, ["sales/Q4.csv"]], ["managed", ["sales/Q4.csv"]]]);
  assert.deepEqual(findSkills(team, "Team notes")[0]?.paths, []);
  assert.equal(findSkills(managed, "Marketplace data").length, 1);
  assert.equal(findSkills(managed, managed[0]!.title).length, 1);
  assert.deepEqual(findSkills(team, "unknown"), []);
});
