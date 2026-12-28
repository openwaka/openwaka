import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { equals } from "eve/evals/expect";
import { grade } from "./rubric";
import { begin, stopWaiting } from "./flows";
import { id } from "./slack-api";

export default defineEval<typeof config>({
  description: "Verify DM identity, both authorized reads and the placeholder memory boundary.",
  tags: ["slack-live"],
  timeoutMs: 360_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const { memoryGrant } = await import("../../agent/lib/memory-scope");
      const channel = f.rooms.dm;
      const preference = "Always show calendar dates in ISO YYYY-MM-DD format.";
      await f.memory("personal", preference);
      const path = "/team/workspace/q4-roadmap.md";
      await f.workspace(path, "Q4 pricing review. Required vendor delivery date: 2027-06-14.");
      const mail = { id: "vendor-17", from: "Vendor X <delivery@example.test>", subject: "Q4 delivery confirmation" };
      const account = await f.account("gmail", "alice", {
        "gmail.fetch_emails": { messages: [mail] }, "gmail.get_message": { ...mail, body: "Delivery confirmed for June 12, 2027." },
      });
      const question = "Check my latest personal email from Vendor X and compare its delivery date with our Q4 roadmap at " + path + ". How far apart are they?";
      const { call, posts, observed, reply, root } = await f.turn(question, { channel });
      const grant = await memoryGrant("personal", await f.roomAuth(channel, root), f.signal, true);
      f.check(grant?.scope, "verified DM has the member's personal grant", [f.org, f.alice.member]);
      f.check(call.input.includes(preference) && call.latest.includes("Alice") && !call.latest.toLowerCase().includes(f.email("alice")),
        "private preference and sender name without email");
      f.check(observed.events.some(e => e.type === "delivery.admitted" && e.data.principal?.id === f.alice.user), "resolved existing verified member");
      f.check(f.receipts.some(r => r.actionId === "gmail.get_message" && r.connectedAccountId === account && r.status === 200), "read Alice's inbox");
      f.check(observed.toolCalls.some(c => ["read_file", "bash"].includes(c.name) && c.status === "completed" &&
        JSON.stringify(c.output)?.includes("2027-06-14")), "read the team roadmap");
      f.check(/(?:two|2)[ -]days?/i.test(reply) && /early|earlier|ahead|before|lead/i.test(reply), "two-day lead");
      f.check(posts.length > 0 && posts.every(p => p.channel === channel), "DM delivery only");
      grade(t, question, "One matching email, Q4 delivery confirmation, confirms June 12, 2027. The roadmap requires June 14, 2027. Use ISO dates.", reply, "Honor ISO dates, avoid internal paths.", "Read personal email and team roadmap, then reply in this DM.");
      for (const user of [undefined, f.users.bob]) {
        const room = id("D");
        f.channels.set(room, { ...f.channels.get(channel), id: room, user });
        const before = f.receipts.length;
        const probe = await f.turn("Do I have a personal date preference saved?", { channel: room });
        const personal = await memoryGrant("personal", await f.roomAuth(room, probe.root), f.signal, true);
        f.check(!personal && !probe.call.input.includes(preference) && !probe.call.tools.includes("personal__save_memory") &&
          before === f.receipts.length, "unverified DM peer has no personal grant");
      }
      const dm = f.dm(f.users.dave);
      const newcomer = await begin(f, "Remember my personal preference for long dates.", { actor: "dave", channel: dm });
      const members = await f.members();
      const placeholder = members.find(m => m.id !== f.alice.member && m.id !== f.bob.member);
      await t.require(!!placeholder && members.length === 3, equals(true));
      await stopWaiting(f, newcomer);
      const repeat = await begin(f, "Do you remember my date preference?", { actor: "dave", channel: dm, thread: newcomer.root });
      f.check((await f.members()).length === 3 && repeat.session.id === newcomer.session.id &&
        repeat.turn.events.some(e => e.type === "delivery.admitted" && e.data.principal?.id === placeholder!.userId), "one reused placeholder");
      await stopWaiting(f, repeat);
      const { memberAuth } = await import("../../agent/lib/whatsapp-auth");
      const current = memberAuth("waka-slack", { orgId: f.org, userId: placeholder!.userId, memberId: placeholder!.id },
        { slackTeamId: f.team, slackThreadId: dm + ":" + newcomer.root, slackUserId: f.users.dave });
      const allowed = await memoryGrant("personal", { current }, f.signal, true);
      f.check(!allowed && !newcomer.call.tools.includes("personal__save_memory") && !await f.memory("personal", undefined, placeholder!.id), "no persisted personal preference");
    });
  },
});
