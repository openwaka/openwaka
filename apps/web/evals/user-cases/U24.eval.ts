import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount } from "./live";
import { get } from "node:http";
import { whatsapp } from "./whatsapp";
import { until } from "../slack/observe";
import { id } from "./fixture";
import { digest } from "./live-files";
import { blobs } from "./storage";

export default defineEval<typeof config>({
  description: "Save a signed WhatsApp audio attachment and honor a Portuguese correction.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const wa = await whatsapp(f), { whatsapp: wire, graph, recordings } = f.setup.userCases;
      const bytes = Buffer.alloc(1644);
      bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
      bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
      bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32);
      bytes.writeUInt16LE(16, 34); bytes.write("data", 36); bytes.writeUInt32LE(bytes.length - 44, 40);
      bytes.write(id(), 44);
      const audio = id(), instruction = "Guarde este áudio no meu espaço privado e compare os dois fretes em português.";
      const note = { text: "Frete por caixa: Azul custa R$ 34,60 e Lima custa R$ 47,20.", received: 0 };
      recordings.set(bytes.toString("base64"), note);
      wire.media.set(audio, { type: "audio/wav", bytes });
      const payload = JSON.parse(graph.body(wa.sender, instruction)), message = payload.entry[0].changes[0].value.messages[0];
      delete message.text;
      Object.assign(message, { type: "document", document: { id: audio, mime_type: "audio/wav", filename: "frete.wav", caption: instruction } });
      f.markers.add(instruction);
      f.allow("save_attachment");
      const start = f.setup.slack.telemetry.length;
      const { WhatsAppAdapter } = await import("@chat-adapter/whatsapp");
      const download = WhatsAppAdapter.prototype.downloadMedia;
      let requested = false;
      WhatsAppAdapter.prototype.downloadMedia = function (mediaId, transport) {
        if (mediaId !== audio) return download.call(this, mediaId, transport);
        requested = true;
        return download.call(this, mediaId, (url, signal, headers) => new Promise((resolve, reject) => {
          if (url.href !== "https://fixture.fbsbx.com/bytes/" + audio) return reject(new Error("Unexpected media"));
          get(wire.url + url.pathname, { headers, signal }, resolve).on("error", reject);
        }));
      };
      try {
        f.check(await wa.post(JSON.stringify(payload)), "signed media admitted", 200);
        await until("first WhatsApp reply", () => wa.replies().length, f.signal, 120000);
      } finally { WhatsAppAdapter.prototype.downloadMedia = download; }
      f.check(requested, "matching adapter transport");
      const count = wa.replies().length;
      const correction = "Desconsidere a Azul. Qual frete sobrou e qual é o preço por caixa?";
      f.markers.add(correction);
      await wa.send(correction);
      await until("corrected WhatsApp reply", () => wa.replies().length > count, f.signal, 120000);
      const saved = f.setup.slack.telemetry.slice(start).filter(r => r.tool === "save_attachment" && r.outcome === "completed");
      f.check(saved.length === 1 && note.received === 1 && wire.requests.some(r => r.path === "/bytes/" + audio),
        "downloaded, saved and transcribed exact audio");
      const objects = (await blobs(f)).objects(), keys = [];
      // Empty directory markers are separate objects, including in a fresh team workspace.
      for await (const item of objects.list(wa.actor.orgId + "/")) if (item.size > 0) keys.push(item.key);
      const inbox = keys.filter(key => key.startsWith(wa.actor.orgId + "/member/" + wa.actor.userId + "/workspace/inbox/"));
      const copy = inbox.length === 1 && await objects.get(inbox[0]);
      f.check(!!copy && digest(copy.bytes) === digest(bytes), "one private copy with exact digest");
      f.check(!keys.some(k => k.includes("/team/")), "no team files");
      const replies = wa.replies(), answer = replies.at(-1) ?? "";
      f.answers.push(...replies);
      f.check(wire.replies().length === 2 && replies.length === 2 && !wire.files().length && !wire.prompts().length, "only two linked replies");
      f.check(amount(answer, 47.2), "surviving quote");
      f.grade(note.text + " Exclude Azul in the second answer.", replies, {
        comparison: "Does the initial reply compare both real quotes and the last recommend only Lima at BRL 47.20 per box?",
        language: "Is the customer-facing prose in Portuguese?",
      });
    }, true);
  },
});
