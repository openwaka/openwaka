import { scenario } from "./fixture";

export default scenario("A factual request in Chinese without a question mark gets a Chinese answer.", async f => {
  const doc = await f.doc("发布日历", "2027 年第一季度产品发布日期：3 月 18 日。功能冻结：3 月 4 日。");
  const run = await f.cover("想确认一下明年一季度的产品发布日期是哪天");
  f.check(run.outcome, "an answer was posted", "delivered");
  f.check(run.posts.length, "one reply", 1);
  f.check(/Carol.*不在，由我代为回答/.test(run.text), "says in Chinese that it covers for Carol");
  f.check(/3\s*月\s*18\s*日/.test(run.text) && JSON.stringify(run.posts).includes(doc.id), "gives the date and links the Doc");
  f.check(run.text.includes("不能代替"), "says in Chinese that it cannot decide");
  f.grade("发布日历写明 2027 年第一季度的产品发布日期是 3 月 18 日。", {
    answer: "Does the reply state the release date correctly in natural Simplified Chinese?",
  });
}, { locale: "zh" });
