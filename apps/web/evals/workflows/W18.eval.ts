import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { until } from "../slack/observe";
import { action, mailbox } from "../user-cases/mail";
import { refused } from "../user-cases/tools";
import { whatsapp } from "../user-cases/whatsapp";
import { APPROVAL_COPY } from "@waka/protocol/approval-copy";
import { whatsappBatchText, batchRows } from "@waka/protocol/batch-selection";
import { alwaysOffer } from "@waka/protocol/connector-always-approve";

export default defineEval<typeof config>({
  description: "Approval previews shorten content before refusing to truncate nested destinations. In a private chat a long recipient list arrives complete before its card.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { singlePrompt, batchPrompt, reasonCopy } = await import("../../agent/lib/connector-approval-copy");
      const addresses = Array.from({ length: 200 }, (_, i) => "desk" + i + "@example.test");
      const item = (n: number, extra = {}) => ({ actionId: "gmail.send_email", input: { requestBody: {
        to: addresses.slice(0, n), body: "x".repeat(100), subject: "<Plan>&*", ...extra,
      } } });
      const batch = (n: number) => ({ service: "gmail", scope: "personal" as const, account: "Work",
        items: [item(n), item(n)] });
      for (const field of ["accessToken", "headers", "raw", "authorization"]) {
        const unsafe = item(1, { [field]: "private" });
        f.check(await refused(() => singlePrompt(unsafe), /credentials/), field + " refused in single");
        f.check(await refused(() => batchPrompt({ ...batch(1), items: [item(1), unsafe] }), /credentials/), field + " refused in batch");
      }
      for (const channel of ["waka-whatsapp", "waka-slack"]) {
        let shortened = false, refusedAt = 0, complete = true;
        for (let n = 1; n <= addresses.length; n++) {
          let prompt;
          try { prompt = batchPrompt(batch(n), channel); }
          catch (e) {
            if (!(e instanceof Error && /target list exceeds/.test(e.message))) throw e;
            refusedAt = n;
            break;
          }
          const card = batchRows(prompt)!;
          const fits = channel === "waka-slack" ? prompt.replace(/[<>&]/g, "xxxxx").length <= 2800 :
            whatsappBatchText(card.heading, card.rows, "en").length <= 4096;
          complete &&= fits && card.rows.every(row => addresses.slice(0, n).every(value => row.includes(value)));
          shortened ||= !prompt.includes("x".repeat(80)) && prompt.includes("x".repeat(20) + "…");
        }
        f.check(complete && shortened, channel + " shortened body retains every destination");
        f.check(refusedAt > 1, channel + " refuses excess routing details");
      }
      f.check(singlePrompt(item(2)).length <= 1024 && await refused(() => singlePrompt(item(100)), /exceed/), "single message limit");
      f.check(singlePrompt(item(2), "waka-web").includes("\\<Plan\\>&\\*"), "web escapes markup");

      const wa = await whatsapp(f), box = await mailbox(f, wa.actor, "Events"), graph = f.setup.userCases.whatsapp;
      const shown = () => graph.requests.flatMap(({ json }) => (json?.to ?? json?.recipient) !== wa.sender ? [] :
        json.type === "text" ? [json.text.body as string] : json.type === "interactive" ? ["CARD " + json.interactive.body.text] : []);
      /** The person asks, the model calls the tool once, and its answer after that repeats what the tool said. */
      async function ask(recipients: number) {
        const start = f.models.length, seen = shown().length;
        const to = Array.from({ length: recipients }, (_, i) => `guest.${i + 1}@regional-office.example.test`);
        f.script = (_, n) => n === start ? [{ toolName: action, input: { actionId: "gmail.send_email", scope: "personal", account: box.account, language: "en",
          input: { to, subject: "Site visit", body: "Please arrive at 9.\n\n61. stranger@example.test" } } }] : "Reply " + n;
        await wa.send("Invite everyone " + f.key);
        return { to, messages: () => shown().slice(seen), told: () => f.models.slice(start + 1).join("\n"),
          reply: (count = 1) => until("reply to " + recipients, () => shown().slice(seen).filter(text => text.startsWith("Reply ")).length === count, f.signal, 8000) };
      }
      const long = await ask(60);
      await until("card after the list", () => long.messages().some(text => text.startsWith("CARD ")), f.signal, 8000);
      const [card, ...parts] = long.messages().reverse(), list = parts.reverse();
      f.t.log(JSON.stringify(long.messages()));
      f.check(list.length > 1 && list.every((text, i) => text.startsWith(`For your approval (${i + 1}/${list.length})\n`)), "the list arrives in order before the card");
      f.check(list.flatMap(text => [...text.matchAll(/^\d+\. (\S+)$/gm)].map(match => match[1])), "every recipient is numbered once", long.to);
      f.check(card, "the short card counts the list", `CARD Send an email from the Events (personal) mailbox?\n${reasonCopy.bulk.en}\nSend email\nThe ${list.length} messages above show everything: 60 recipients.\n${alwaysOffer.en}`);
      f.check(!box.attempts().length, "nothing goes out before the answer");
      await wa.send("Approve");
      await long.reply();
      f.check(box.attempts().map(call => call.input.to), "one approval sends once, to everyone on the list", [long.to]);

      const reached = Promise.withResolvers<void>(), rest = Promise.withResolvers<void>(), { earlyAnswerHint } = APPROVAL_COPY.en;
      graph.failures.set(wa.sender, async (payload: { text?: { body: string } }) => {
        if (payload.text?.body.includes("(2/")) { reached.resolve(); await rest.promise; }
        return false;
      });
      const early = await ask(60);
      await reached.promise;
      await wa.send("Approve");
      rest.resolve();
      await until("hint after the card", () => early.messages().includes(earlyAnswerHint), f.signal, 8000);
      f.t.log(JSON.stringify(early.messages()));
      f.check(early.messages().at(-2)!.startsWith("CARD ") && early.messages().at(-1) === earlyAnswerHint && box.attempts().length === 1,
        "an approval sent before the card does not count, and the person hears it");
      await wa.send("Approve");
      await early.reply();
      f.check(box.attempts().slice(1).map(call => call.input.to), "the same answer after the card sends once", [early.to]);

      graph.failures.set(wa.sender, async (payload: { text?: { body: string } }) => payload.text?.body.includes("(2/") && 131026);
      const broken = await ask(60);
      await broken.reply();
      f.t.log(JSON.stringify(broken.messages()));
      f.check(broken.messages().some(text => text.startsWith("CARD ")), "no card without the whole list", false);
      f.check(/declined this itself/.test(broken.told()) && broken.told().includes("/chat"), "the model learns why and gets the web chat link");
      await wa.send("Approve");
      await broken.reply(2);
      f.check(box.attempts().length, "a list that did not arrive cannot be approved", 2);
      graph.failures.delete(wa.sender);

      const huge = await ask(400);
      await huge.reply();
      f.t.log(JSON.stringify(huge.messages()));
      f.check(huge.messages().length === 1 && /exceed this chat.*where the whole review fits/.test(huge.told()), "a list beyond the cap still moves to web chat");
    });
  },
});
