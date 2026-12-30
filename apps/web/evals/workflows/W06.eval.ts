import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, mobile, streamed } from "./live";
import { get } from "node:http";
import { whatsapp } from "../user-cases/whatsapp";
import { id } from "../user-cases/fixture";
import { blobs } from "../user-cases/storage";
import { digest } from "../user-cases/live-files";
import { amount } from "../user-cases/live";
import { until } from "../slack/observe";
import { workspace } from "./workspace";

export default defineEval<typeof config>({
  description: "Amend the tax basis of a WhatsApp PDF using a separate local voice recording.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const wa = await whatsapp(f), { whatsapp: wire, graph, office, recordings } = f.setup.userCases;
      const snapshot = await workspace(f, wa.actor), pdf = Buffer.from(office.invoice, "base64"), audio = Buffer.alloc(1644);
      audio.write("RIFF"); audio.writeUInt32LE(audio.length - 8, 4); audio.write("WAVEfmt ", 8);
      audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
      audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32);
      audio.writeUInt16LE(16, 34); audio.write("data", 36); audio.writeUInt32LE(audio.length - 44, 40);
      audio.write(id(), 44);
      const caption = "Save this invoice privately and check its total in USD.";
      const correction = "Actually freight is tax exempt. Recalculate, then save the corrected summary, including subtotal, tax and total, in /member/workspace/invoice-note.md.";
      const invoice = id(), voice = id(), note = { text: correction, received: 0 };
      recordings.set(audio.toString("base64"), note);
      wire.media.set(invoice, { type: "application/pdf", bytes: pdf });
      wire.media.set(voice, { type: "audio/wav", bytes: audio });
      f.allow("save_attachment");
      f.markers.add(caption);
      f.markers.add("audio/wav");
      const { WhatsAppAdapter } = await import("@chat-adapter/whatsapp");
      const download = WhatsAppAdapter.prototype.downloadMedia;
      WhatsAppAdapter.prototype.downloadMedia = function (key) {
        return download.call(this, key, (url, signal, headers) => new Promise((resolve, reject) => {
          if (![invoice, voice].includes(key) || url.href !== "https://fixture.fbsbx.com/bytes/" + key)
            return reject(new Error("Unexpected media transport"));
          get(wire.url + url.pathname, { headers, signal }, resolve).on("error", reject);
        }));
      };
      const trace = f.setup.slack.telemetry.length;
      let next = 0;
      try {
        f.check(await wa.post(graph.mediaBody(wa.sender, "document", { id: invoice, mime_type: "application/pdf", filename: "inv_4092.pdf", caption })),
          "signed PDF accepted", 200);
        await until("invoice reply", () => wa.replies().length, f.signal, 120000);
        next = f.requests.length;
        f.check(await wa.post(graph.mediaBody(wa.sender, "audio", { id: voice, mime_type: "audio/wav", voice: true })),
          "separate signed audio accepted", 200);
        await until("voice reply", () => wa.replies().length >= 2, f.signal, 120000);
      } finally { WhatsAppAdapter.prototype.downloadMedia = download; }
      await Promise.all(f.observers);
      const objects = (await blobs(f)).objects(), base = wa.actor.orgId + "/member/" + wa.actor.userId + "/workspace/";
      const inbox = [];
      for await (const entry of objects.list(base + "inbox/")) if (entry.size) inbox.push(digest((await objects.get(entry.key))!.bytes));
      const files = await snapshot(), text = files.get(base + "invoice-note.md")?.toString() ?? "";
      // The request asks for a private copy, not for a folder. Only the voice note has to go through the tool, which transcribes it.
      const kept = [...files].filter(([key]) => key.startsWith(base)).map(([, bytes]) => digest(bytes));
      f.check(inbox.includes(digest(audio)) && [...inbox, ...kept].includes(digest(pdf)) &&
        inbox.every(hash => [digest(pdf), digest(audio)].includes(hash)), "private PDF and audio match source digests");
      f.check([invoice, voice].every(key => wire.requests.some(r => r.auth && r.path === "/bytes/" + key)) &&
        f.setup.slack.telemetry.slice(trace).filter(r => r.tool === "save_attachment" && r.outcome === "completed").length ===
          (inbox.includes(digest(pdf)) ? 2 : 1), "two matched media downloads and saves");
      f.check(note.received === 1 && f.models.slice(next).some(s => s.includes(correction)) &&
        streamed(f, next).some(c => c.name === "bash"), "local voice instruction and recalculation");
      const subtotal = 24000 + 3500 + 2500, tax = Math.round((subtotal - 2500) * 0.08);
      const original = subtotal + Math.round(subtotal * 0.08), revised = subtotal + tax;
      const replies = wa.replies();
      f.t.log(f.scrub({ replies, mediaDownloads: wire.requests.filter(r => r.path.startsWith("/bytes/")).length,
        saved: inbox.length, toolNames: streamed(f).map(c => c.name), matched: note.received }));
      f.answers.push(...replies);
      f.check(replies.length === 2 && replies.every(mobile) && amount(replies[0], original / 100) && amount(replies[1], revised / 100),
        "both exact totals delivered to WhatsApp");
      f.check([subtotal, tax, revised].every(n => amount(text, n / 100)) && ![...files.keys()].some(k => k.includes("/team/")), "corrected private note in cents");
      f.grade("Original USD 324.00. Freight 25 remains in subtotal 300 but only 275 is taxed at 8%. Tax 22, revised total 322.",
        { replies, text }, { correction: "Is the freight exemption explained and applied without dropping freight, with a truthful saved summary?" });
    }, { audio: true });
  },
});
