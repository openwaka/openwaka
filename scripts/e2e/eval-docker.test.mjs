import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { expectTeamFiles, forgetTeamFiles, stageTeamFiles } from "./eval-seeds.mjs";
import { shareWorkflowFiles } from "./fake-everyday.mjs";
import { dockerWrapper } from "./slack-evals.mjs";

/** A `docker` that records its arguments and prints a container ID. */
async function fakeDocker(t) {
  const dir = await mkdtemp(join(tmpdir(), "waka-eval-docker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin"), log = join(dir, "calls");
  await mkdir(bin);
  await writeFile(log, "");
  await writeFile(join(bin, "docker"), `#!/bin/sh\necho "$*" >> "${log}"\necho container-1\n`, { mode: 0o700 });
  const { PATH } = process.env;
  process.env.PATH = bin + ":" + PATH;
  t.after(() => { process.env.PATH = PATH; });
  return { dir, calls: async () => (await readFile(log, "utf8")).trim().split("\n") };
}

const start = async (wrapper, session) => {
  const child = spawn(wrapper, ["run", "--label", "eve.sandbox.tag.sessionId=" + session, "image"], { stdio: ["ignore", "pipe", "inherit"] });
  const output = child.stdout.setEncoding("utf8").toArray();
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  return (await output).join("").trim();
};

const pause = () => new Promise(resolve => setTimeout(resolve, 300));
const files = [["/team/workspace/plan.md", "Plan"]];
const commands = async calls => (await calls()).map(call => call.split(" ")[0]);

test("a sandbox that starts before its case staged the team files still gets them", async t => {
  const { dir, calls } = await fakeDocker(t);
  await expectTeamFiles(dir, "case-a");
  const container = start(await dockerWrapper(dir), "s1");
  await pause();
  assert.deepEqual(await calls(), [""], "the sandbox waits");
  await stageTeamFiles(dir, "s1", files);
  assert.equal(await container, "container-1");
  assert.deepEqual(await commands(calls), ["run", "cp", "exec"]);
  assert.equal(await readFile(join(dir, "seed/s1/team/workspace/plan.md"), "utf8"), "Plan");
});

test("a case that ends does not take the team files of another running case away", async t => {
  const { dir, calls } = await fakeDocker(t);
  const wrapper = await dockerWrapper(dir);
  await expectTeamFiles(dir, "case-a");
  await expectTeamFiles(dir, "case-b");
  await forgetTeamFiles(dir, "case-a");
  const container = start(wrapper, "s2");
  await pause();
  assert.deepEqual(await calls(), [""], "case B's sandbox still waits");
  await stageTeamFiles(dir, "s2", files);
  await container;
  assert.deepEqual(await commands(calls), ["run", "cp", "exec"]);
  await forgetTeamFiles(dir, "case-b");
  assert.deepEqual(await readdir(join(dir, "seed/expected")), []);
});

test("a case without team files does not wait for one that has them", async t => {
  const { dir, calls } = await fakeDocker(t);
  const wrapper = await dockerWrapper(dir), began = Date.now();
  await start(wrapper, "s1");
  await expectTeamFiles(dir, "case-b");
  const container = start(wrapper, "s2");
  await stageTeamFiles(dir, "s2", []);
  await container;
  assert.ok(Date.now() - began < 5_000);
  assert.deepEqual(await commands(calls), ["run", "run"]);
});

test("the sandbox's user and this machine's can both change staged workflow files", async t => {
  const { dir, calls } = await fakeDocker(t);
  shareWorkflowFiles(dir);
  const [call] = await calls();
  assert.match(call, /^run --rm --pull=never --network none -u 0 /);
  assert.ok(call.includes(`type=bind,src=${dir},dst=/files`));
  assert.match(call, /chmod -R a\+rwX \/files$/);
});
