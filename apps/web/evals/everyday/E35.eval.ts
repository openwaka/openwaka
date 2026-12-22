import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { archive } from "./artifacts";
import { writeZip } from "../../../../packages/db/src/zip";
import { route } from "../user-cases/storage";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "Administrators can preview, import, edit and round-trip an executable skill.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const member = await f.member(), web = await f.web(member), admin = await f.web(await f.teammate(member.orgId, "admin"));
      const listing = async () => (await (await api(admin, "skills")).json()).managed as { name: string; enabled: boolean }[];
      const [pkg] = await listing(), managed = "managed-skills/[name]", target = "weekly-copy";
      const change = (body: object) => api(admin, managed, "POST", body, { name: pkg.name });
      f.check(pkg.enabled && (await change({ enabled: false })).ok && !(await listing()).find(p => p.name === pkg.name)?.enabled, "managed toggle persists");
      f.check((await change({ enabled: true })).ok && (await change({ target })).ok, "enable and copy managed package");
      const file = "skills/[name]/file", manifest = "?path=SKILL.md";
      const copy = await api(admin, file, "GET", undefined, { name: target }, manifest);
      f.check(copy.ok && /^name: weekly-copy$/m.test(await copy.text()), "renamed frontmatter");
      const name = "weekly-rollup", path = "skills/[name]", script = "#!/bin/sh\nprintf ready\n";
      const source = "---\nname: " + name + "\ndescription: Summarize orders\n---\nCompile totals.\n";
      const bytes = writeZip([{ path: name + "/SKILL.md", bytes: Buffer.from(source) },
        { path: name + "/scripts/check", bytes: Buffer.from(script), executable: true }]);
      const submit = (dry = false) => {
        const body = new FormData();
        body.set("zip", new File([bytes], "rollup.zip", { type: "application/zip" }));
        return route("orgs/[orgId]/skills/import", { orgId: member.orgId }, admin.cookie,
          { method: "POST", body, query: dry ? "?dryRun=1" : "" });
      };
      const preview = await submit(true);
      f.check(preview.ok && (await preview.json()).scripts.includes("scripts/check") &&
        (await api(admin, path, "GET", undefined, { name })).status === 404, "script preview with no writes");
      f.check((await submit()).ok && (await submit()).status === 409, "one import then name collision");
      const read = await api(admin, file, "GET", undefined, { name }, manifest);
      const etag = read.headers.get("etag"), edited = source + "Include fees.";
      const save = (content: string, version = etag) => api(admin, file, "PUT", { content, etag: version }, { name }, manifest);
      const saved = await save(edited);
      const current = (await saved.json()).etag;
      f.check(!!etag && saved.ok && !!current && current !== etag && (await save(source)).status === 409, "conditional write and stale ETag");
      for (const [text, error] of [["invalid", "invalid_skill_file"], [source + "\0", "not_text"]]) {
        const result = await save(text, current);
        f.check(result.status === 400 && (await result.json()).error === error, error);
      }
      f.check((await api(web, path, "DELETE", undefined, { name })).status === 403 &&
        (await api(web, managed, "POST", { enabled: false }, { name: pkg.name })).status === 403, "member cannot mutate packages");
      const download = await api(web, path + "/export", "GET", undefined, { name });
      const zip = archive(new Uint8Array(await download.arrayBuffer())), entry = zip.get(name + "/scripts/check");
      f.check(download.ok && entry?.executable && entry.bytes.toString() === script &&
        zip.get(name + "/SKILL.md")?.bytes.toString() === edited, "ZIP executable and saved body intact");
      for (const folder of [target, name]) f.check((await api(admin, path, "DELETE", undefined, { name: folder })).ok, "removed " + folder);
    });
  },
});
