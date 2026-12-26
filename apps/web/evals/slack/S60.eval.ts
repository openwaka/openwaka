import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { nodes, visibleText } from "./assertions";
import { fixture } from "./fixture";
import { begin, has, resume } from "./flows";
import type { Model } from "./observe";

export default defineEval<typeof config>({
  description: "A teammate's DM answer goes back to the thread that asked, or privately, only after one press on a card with the exact text.",
  tags: ["slack-protocol"],
  timeoutMs: 240_000,
  async test(t) {
    await fixture(t, "protocol", async f => {
      const { room, private: hidden, dm: aliceDm } = f.rooms, bobDm = f.dm(f.users.bob);
      f.rosters.set(hidden, [f.users.alice, f.users.bot]);
      const waiting = "Messaged Bob, waiting for a reply.";
      const isWaiting = (call: Model) => /waiting\\*":true/.test(call.input);
      const relays = (call: Model) => [...call.input.matchAll(/- ([0-9a-f]{8}-[0-9a-f-]{27}): /g)].map(match => match[1]);
      const ask = async (channel: string, text: string, reply: string, extra = {}) => {
        const start = f.models.length;
        f.script = (_, i) => i === start ? [{ toolName: "send_slack_dm", input: { recipient: "@bob", text, ...extra } }] : reply;
        const flow = await begin(f, "DM Bob: " + text, { channel });
        const sent = await resume(f, flow, "approve");
        return { flow, sent, dm: sent.posts.find(m => m.channel === bobDm), last: f.models.at(-1)! };
      };
      const answer = (text: string, thread?: string) => {
        const start = f.models.length;
        f.script = (call, i) => i === start ? [{ toolName: "answer_slack_dm", input: { relay: relays(call).at(-1), answer: text } }] : "Done.";
        return begin(f, text, { actor: "bob", channel: bobDm, thread });
      };

      const open = await ask(room, "Does Friday work?", waiting);
      f.check(isWaiting(open.last) && open.sent.posts.some(m => m.channel === room && m.thread_ts === open.flow.root && m.text === waiting),
        "the thread says that it waits for Bob");
      f.check(!!open.dm?.text.includes("Alice Chen") && open.dm.text.includes("From a thread in [#room](") && open.dm.text.includes(room),
        "the DM names the asker and links the channel Bob is in");
      const words = "Friday works, after 10.";
      const card = await answer(words, open.dm?.ts);
      f.check(["post_in_thread", "tell_privately"].every(option => card.posts.some(m => m.channel === bobDm && has(m, option))) &&
        nodes(card.posts.map(m => m.blocks)).some(n => n.text === "Only tell Alice Chen privately"), "one card with both choices");
      f.check(card.reply.includes("Tell Alice Chen this answer?") && card.reply.includes("@Alice Chen Bob says: " + words), "the card shows the exact message");
      f.check(f.accepted.some(m => m.channel !== bobDm && visibleText(m).includes(words)), "nothing leaves Bob's DM before the press", false);
      const posted = await resume(f, card, "post_in_thread");
      f.check(posted.posts.filter(m => m.channel !== bobDm).map(m => [m.channel, m.thread_ts, m.text]), "one post in the original thread, for Alice",
        [[room, open.flow.root, `<@${f.users.alice}> Bob says: ${words}`]]);

      const unseen = await ask(hidden, "Is the forecast final?", waiting);
      f.check(!!unseen.dm?.text.includes("From a channel thread"), "the DM says only that it came from a channel");
      f.script = () => "Hello Bob.";
      const other = await begin(f, "What can you do?", { actor: "bob", channel: bobDm });
      f.check(relays(other.call).length === 1 && !other.turn.interactions.length && !other.posts.some(m => has(m, "tell_privately")), "an unrelated message shows no card");
      const late = await answer("Not yet, on Monday.");
      f.check(late.reply.includes("The original thread is in a channel you are not in."), "the card says that Bob is not in the channel");
      const told = await resume(f, late, "tell_privately");
      const [message, ...more] = told.posts.filter(m => m.channel !== bobDm);
      f.check(!more.length && message?.channel === aliceDm && message.text.startsWith("Bob answered: Not yet, on Monday.") && message.text.includes(hidden),
        "Alice gets the answer and the link in her own DM");
      f.check(f.calls.some(c => [bobDm, f.users.bob].includes(String(c.fields.channel)) && JSON.stringify(c.fields).includes(hidden)) ||
        f.models.some(m => m.active.userId === f.users.bob && m.input.includes(hidden)), "Bob and his model never see the channel", false);

      const note = await ask(room, "The report is out.", "Sent.", { expectsAnswer: false });
      f.check(!!note.dm && !isWaiting(note.last) && note.sent.posts.some(m => m.channel === room && m.text === "Sent."), "a DM that only informs waits for nothing");
      f.script = () => "You're welcome.";
      f.check(relays((await begin(f, "Thanks!", { actor: "bob", channel: bobDm })).call), "and leaves no open question", []);
    });
  },
});
