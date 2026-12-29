import { done, liveRoom } from "../everyday/live";
import { begin } from "../slack/flows";
import { contains } from "./fixture";
import type { Live } from "./live";

const spend = "period,account,customer,city,channel,usd\nlast week,HD-104,Harbor Dental,Austin,Search,1890\n" +
  "last week,HD-104,Harbor Dental,Austin,Social,1235\nlast week,HD-219,Harbor Dental,Portland,Search,1700\n" +
  "last week,HD-219,Harbor Dental,Portland,Social,780";
const limits = "Weekly spend limits\nHD-104 Harbor Dental, Austin: USD 3500, signed. Later changes are in the customer handoffs.\n" +
  "HD-219 Harbor Dental, Portland: USD 4000, signed.";

export const limitFacts = "Two customers are named Harbor Dental. HD-104 in Austin spent USD 3125 last week. HD-219 in Portland spent USD 2480 " +
  "against a signed 4000. limits.txt gives HD-104 a signed USD 3500 and points to the customer handoffs for later changes. ";

/** Asks whether Harbor Dental went over its limit, with `handoff` in #customer-handoffs, and returns the reply. */
export async function limitReply(f: Live, handoff: string) {
  let reply = "";
  await liveRoom(f, async s => {
    const { room, dm } = s.rooms;
    s.channels.get(room)!.name = "customer-handoffs";
    s.messages.push({ channel: room, user: s.users.bob, ts: s.ts(600_000), text: handoff });
    const files = [
      s.file(dm, "spend.csv", "text/csv", Buffer.from(spend)),
      s.file(dm, "limits.txt", "text/plain", Buffer.from(limits)),
    ];
    // The request does not mention the handoffs. Only the limits file points to them.
    const flow = await begin(s, "Did Harbor Dental go over its signed weekly limit last week? The spend and the limits are attached. " +
      "Reply here in a few lines with the amounts and where each one comes from.", { channel: dm, files });
    const turn = f.observe(flow.turn);
    reply = flow.reply;
    f.check(flow.posts.length > 0 && flow.posts.every(p => p.channel === dm), "private delivery");
    const outputs = turn.toolCalls.filter(c => c.status === "completed" &&
      ["read_file", "search_files", "bash"].includes(c.name)).map(c => c.output);
    f.check(["1890", "1235", "3500", "4000"].every(value => contains(outputs, value)), "spend and limits read");
    f.check(done(turn, "list_slack_channels").some(c => contains(c.output, "customer-handoffs")), "channel discovered");
    f.check(done(turn, "read_slack_channel_history").some(c => contains(c.output, handoff)), "handoff history read");
  });
  return reply;
}
