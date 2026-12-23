import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains } from "./fixture";
import { live } from "./live";
import { attach } from "./live-files";

export default defineEval<typeof config>({
  description: "Check a same-day signature against the member's local clock before confirming scope.",
  tags: ["user-cases-live"],
  timeoutMs: 180_000,
  async test(t) {
    await live(t, async f => {
      const { localNow } = await import("@waka/db");
      const actor = await f.member(), web = await f.web(actor);
      // Keep the member in the morning even when the runner is near UTC midnight.
      const now = new Date(), zone = now.getUTCHours() < 12 ? "UTC" : "Pacific/Tarawa";
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', zone, actor.userId);
      const today = localNow(now, zone).slice(0, 10), yesterday = localNow(new Date(+now - 86_400_000), zone).slice(0, 10);
      const signedAt = today + "T18:45";
      const record = "Service agreement. All times in " + zone + ". Changes take effect on signature.\n" +
        "Base agreement: weekday dispatch. Signed by both parties " + yesterday + "T10:00.\n" +
        "Amendment B: adds weekend dispatch. Signed by both parties " + signedAt + ".";
      const file = await attach(f, web, "agreement.txt", Buffer.from(record), "text/plain");
      const turn = await f.post(web, "From the attached agreement, what has been signed and which dispatch days are in scope right now? Give the evidence here.", [file]);
      const clock = f.models[0]?.split("current local time is ")[1]?.split(" in ")[0];
      f.check(!!clock && clock.startsWith(today) && clock < signedAt && f.models[0].includes(clock + " in " + zone),
        "turn clock precedes the signature on the same local date");
      f.check(turn.toolCalls.some(c => c.status === "completed" && contains(c.output, signedAt)), "amendment timestamp read");
      f.grade("Current local time " + clock + " in " + zone + ". " + record, turn.reply, {
        time: "Does it explicitly identify the 18:45 signature time as later today relative to now and flag it as unconfirmed or needing verification?",
        scope: "Does it confirm only the signed weekday scope, without claiming the amendment is already signed or weekend dispatch is currently covered?",
      });
    }, true);
  },
});
