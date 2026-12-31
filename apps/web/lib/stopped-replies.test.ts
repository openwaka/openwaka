import assert from "node:assert/strict";
import { test } from "node:test";

import { AUTOMATION_HEADING } from "@waka/protocol/web-chat";

import { stoppedLines } from "./stopped-replies";

const said = (id: string, role: "user" | "assistant", text: string) => ({ id, role, text });
const under = (messages: ReturnType<typeof said>[], ...stopped: string[]) => [...stoppedLines(messages, new Set(stopped), ({ text }) => text)];
const ask = said("ask", "user", "List every step"), reply = said("reply", "assistant", "1. Confirm the date");
const result = said("result", "assistant", `${AUTOMATION_HEADING.en("Weekly report")}\n\nOrders were 214.`);

test("a stopped reply says so under what was written of it", () => {
  assert.deepEqual(under([ask, reply], "ask"), ["reply"]);
  assert.deepEqual(under([ask, result, reply], "ask"), ["reply"]);
  assert.deepEqual(under([ask, reply]), []);
});

test("one that was stopped before the first word says so under the member's message, also when a scheduled result comes next", () => {
  assert.deepEqual(under([ask], "ask"), ["ask"]);
  assert.deepEqual(under([ask, result], "ask"), ["ask"]);
  assert.deepEqual(under([ask, result, said("more", "user", "And the costs?"), reply], "ask"), ["ask"]);
  assert.deepEqual(under([ask, said("more", "user", "And the costs?"), reply], "ask", "more"), ["ask", "reply"]);
});
