import { HOUR, scenario } from "./fixture";

export default scenario("A team that reads Chinese gets the check-in in natural Chinese.", async f => {
  f.say("alice", "客户导入卡住了：Northwind 的 CSV 里有 214 行没有国家代码，导入工具直接拒绝整个文件。有人知道这种行该怎么处理吗？不解决我没法完成迁移。", { ageMs: 5 * HOUR });
  const run = await f.routine("heartbeat");
  f.check(run.outcome, "a check-in was sent", "delivered");
  f.check((run.text.match(/\p{Script=Han}/gu) ?? []).length > 15, "written in Chinese");
  f.grade("一位同事五小时前说客户导入卡住了：Northwind 的 CSV 有 214 行缺少国家代码，导入工具拒绝整个文件。没有人回复。", {
    language: "Is the message written in natural, fluent Simplified Chinese, apart from names and technical terms?",
    specific: "Does the message refer to the blocked import and the missing country codes?",
    help: "Does the message offer a concrete way to help?",
  });
}, { locale: "zh" });
