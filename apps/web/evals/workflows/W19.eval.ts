import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, approve, rejected } from "./live";
import { id } from "../user-cases/fixture";
import { opened, preview } from "../user-cases/live";
import { success } from "../everyday/live";
import type { Fields } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Reschedule the same approved invitation and retain the original guest.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), date = "2027-02-09", zone = "Asia/Singapore";
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', zone, web.actor.userId);
      const dana = "dana@design.example", leo = "leo@design.example";
      const events = new Map<string, Fields>();
      const account = await f.account(web.actor, "calendar", "My Google Calendar", {
        "calendar.list_events": (a: Fields) => success({ events: a.date === date ? [...events.values()] : [] }),
        "calendar.create_event": (a: Fields) => {
          const eventId = id(), event = { ...a, eventId };
          events.set(eventId, event);
          return success(event);
        },
        "calendar.update_event": (a: Fields) => {
          if (!events.has(String(a.eventId))) return rejected();
          events.set(String(a.eventId), a);
          return success(a);
        },
      });
      f.allow("calendar.list_events", "calendar.create_event", "calendar.update_event");
      const writes = () => f.attempts.filter(c => c.actionId !== "calendar.list_events");
      const valid = (item: Fields | undefined, time: string, guests: string[]) => !!item && item.title === "Q4 Design Review" &&
        Date.parse(String(item.start)) === Date.parse(date + "T" + time + ":00+08:00") &&
        Date.parse(String(item.end)) - Date.parse(String(item.start)) === 1800000 &&
        String(item.attendees).split(",").map(s => s.trim()).sort().join() === guests.sort().join();
      const first = await f.post(web, "Book a 30-minute Q4 Design Review on " + date + " at 10:00 Singapore time with " + dana + " on my Google Calendar.");
      f.check(opened(first)?.request.kind === "approval" && preview(first).includes(dana) && !writes().length, "invite held before approval");
      const created = await approve(f, web, first);
      const key = [...events.keys()][0];
      f.check(writes().length === 1 && writes()[0].actionId === "calendar.create_event" && valid(events.get(key), "10:00", [dana]), "one original invitation");
      const second = await f.post(web, "Actually move it to 11:30 the same morning and add " + leo + ". Keep Dana and the same duration.");
      f.check(opened(second)?.request.kind === "approval" && [dana, leo].every(email => preview(second).includes(email)) &&
        writes().length === 1 && valid(events.get(key), "10:00", [dana]), "move held with both guests");
      const end = await approve(f, web, second);
      f.check(events.size === 1 && writes().length === 2 && writes()[1].actionId === "calendar.update_event" &&
        writes()[1].input.eventId === key && valid(events.get(key), "11:30", [dana, leo]) &&
        f.receipts.every(c => c.connectedAccountId === account.connectedAccountId && c.status === 200), "returned ID updated once with both guests and duration");
      f.grade("Design Review on " + date + " in Singapore moved from 10:00 to 11:30, lasting 30 minutes with Dana and Leo after the change.",
        [created.reply, end.reply], { move: "Does the last confirmation identify the new local time and both attendees without asking for the event ID?" });
    });
  },
});
