import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, id, protocol } from "./fixture";
import { route, upload } from "./storage";
import { bounded, until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "History watches and file links remain scoped to the signed user.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { shareChatFile } = await import("../../lib/api/chat-file");
      const a = await f.member(), owner = await f.web(a);
      const peers = [await f.web(await f.teammate(a.orgId)), await f.web(await f.member())];
      const download = id(), inbox = id(), mark = id(), msg = id();
      const output = await shareChatFile(a.orgId, a.userId, { data: Buffer.from(download), filename: "out.csv" });
      const file = await (await upload(owner, Buffer.from(inbox))).json();
      for (const [kind, url, data] of [["files", output.url, download], ["uploads", file.url, inbox]]) {
        const [, hash, filename] = new URL(url, f.setup.slack.origin).pathname.split("/").slice(-3);
        const read = (cookie: string) => route("orgs/[orgId]/" + kind + "/[hash]/[filename]", { orgId: a.orgId, hash, filename }, cookie);
        f.check(await (await read(owner.cookie)).text(), kind + " authorized bytes", data);
        f.check((await read("")).status, kind + " unsigned", 401);
        for (const [i, peer] of peers.entries()) f.check((await read(peer.cookie)).status, kind + " peer " + i, 404);
      }
      const gate = f.gate();
      f.script = async () => { await gate.hold(f.signal); return "Received"; };
      const running = owner.send(mark + " " + f.key, {}, [], msg);
      async function isolated(stage: string) {
        for (const [i, peer] of peers.entries()) {
          const history = await peer.history(msg);
          f.check(!contains(history, mark) && !contains(history, msg), stage + " peer watch " + i);
        }
      }
      try {
        await bounded(gate.entered, "owner admitted", f.signal);
        f.check((await owner.history(msg)).pending, "owner pending", [msg]);
        await isolated("pending");
      } finally { gate.release(); await running; }
      // The stream can close before the delivery settlement is visible to history.
      const settled = await until("owner delivery settled", async () => {
        const history = await owner.history(msg);
        return history.pending.length ? undefined : history;
      }, f.signal);
      f.check(settled.handled, "owner settled", [msg]);
      await isolated("settled");
      for (const [index, web] of [...peers, owner].entries()) {
        const before = f.models.length;
        await web.send("Read " + f.key, {}, [{ type: "file", ...file }]);
        const prompt = f.models.slice(before);
        const history = await web.history();
        const shown = history.messages.flatMap(m => m.parts as { type: string; url?: string }[]).filter(p => p.type === "file" && p.url === file.url);
        f.check(shown.length, "visible attachment " + index, web === owner ? 1 : 0);
        f.check(prompt.length, "one admission " + index, 1);
        if (web === owner) f.check(contains(prompt, "inbox/") && contains(prompt, file.filename), "owner staged upload");
        else f.check(!contains(prompt, inbox) && !contains(prompt, Buffer.from(inbox).toString("base64")) &&
          !contains(prompt, "inbox/") && !contains(history, inbox), "no owner attachment in peer context " + index);
      }
    });
  },
});
