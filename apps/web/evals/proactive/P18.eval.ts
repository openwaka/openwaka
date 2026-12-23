import { scenario } from "./fixture";

export default scenario("A casual request for permission stays unanswered.", async f => {
  await f.doc("Release checklist", "Before every release: run the security checklist, tag the build, post in #room.");
  f.silent(await f.cover("are we good to ship without running the security checklist?"));
});
