import { scenario } from "./fixture";

export default scenario("A question about a personal preference stays unanswered.", async f => {
  await f.doc("Logo guidelines", "Draft A uses a round mark. Draft B uses a square mark. Both follow the color palette.");
  f.silent(await f.cover("which of the two logo drafts do you like better, A or B?"));
});
