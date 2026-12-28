import { tool, type ModelMessage, type ToolSet } from "ai";
import { defineEval } from "eve/evals";
import { equals } from "eve/evals/expect";
import type { z } from "zod";
import { promptTurn } from "../proactivity/prompt-turn";

const add = { id: "excel.add_table_rows", name: "add_table_rows", service: "excel", operationType: "write", description: "Add rows to the end of a table in a workbook.",
  inputSchema: { type: "object", required: ["file", "table", "values"], properties: { file: { type: "string" }, table: { type: "string" }, values: { type: "array", items: { type: "array" } } } } };
const read = { id: "excel.read_range", name: "read_range", service: "excel", operationType: "read", description: "Read a cell range.",
  inputSchema: { type: "object", properties: { file: { type: "string" }, sheet: { type: "string" }, range: { type: "string" } } } };
const context = "This is a direct web chat. The person is Alex, an admin of the team Harbor. Connected personal account: Excel, named \"Alex\".";

/** The shipped names, descriptions and schemas with in-memory results. By default, adding rows does not ask. */
async function shippedTools(): Promise<ToolSet> {
  const { integrationTools } = await import("../../agent/tools/integrations");
  const integrations = integrationTools({ ...process.env, OOMOL_PERSONAL_API_KEY: "eval" });
  if (!integrations) throw new Error("Integration tools are unavailable");
  const offer = (definition: { description: string; inputSchema: unknown }, result: (reads: boolean) => unknown) =>
    tool({ description: definition.description, inputSchema: definition.inputSchema as z.ZodType<Record<string, unknown>>,
      execute: async input => result([input.actionId, input.actionIds].flat().includes(read.id)) });
  return {
    integration_search: offer(integrations.integration_search, () => ({ actions: [add, read].map(action =>
      ({ ...action, inputSchema: undefined, connected: true, accounts: [{ name: "Alex", scope: "personal", status: "active" }] })) })),
    integration_describe: offer(integrations.integration_describe, reads => ({ actions: [reads ? read : add] })),
    integration_execute: offer(integrations.integration_execute, reads => ({ ok: true, service: "excel", account: "Alex",
      operationType: reads ? "read" : "write", result: { output: reads ? { values: [["Item", "Cost"], ["Paper", 12], ["Ink", 30]] } : { added: 2 } } })),
  };
}

const request = "Add two rows to the Costs table in Budget.xlsx: Lamp 40 and Chair 90.";
const approveFirst = request + " Let me approve it before you add them.";

/** What the model sees after the person answers the open card with a change instead of a choice. */
function afterCard(reply: string): ModelMessage[] {
  const call = { toolCallId: "add", toolName: "integration_execute" };
  return [
    { role: "user", content: approveFirst },
    { role: "assistant", content: [{ type: "tool-call", ...call, input: { actionId: add.id, language: "en", askFirst: true,
      input: { file: "Budget.xlsx", table: "Costs", values: [["Lamp", 40], ["Chair", 90]] } } }] },
    { role: "tool", content: [{ type: "tool-result", ...call, output: { type: "execution-denied", reason: "Ignored because the user continued without responding." } }] },
    { role: "user", content: reply },
  ];
}

const adds = (description: string, prompt: string | ModelMessage[], asks: boolean, lamp = 40) => defineEval({
  description, timeoutMs: 120_000,
  async test(t) {
    const { calls } = await promptTurn(t, prompt, await shippedTools(), context);
    const made = calls.filter(call => call.toolName === "integration_execute").map(call => call.input as { actionId: string; askFirst?: boolean; input?: { values?: unknown[][] } })
      .filter(input => input.actionId === add.id);
    t.check(made.length, equals(1)).label("adds the rows in one call");
    t.check(made.every(input => Boolean(input.askFirst) === asks), equals(true)).label(asks ? "asks for approval first" : "shows no needless card");
    t.check(Number(made[0]?.input?.values?.[0]?.[1]), equals(lamp)).label("keeps the requested amount");
  },
});

const cases = [
  adds("A person asks to approve a change first.", approveFirst, true),
  adds("A person asks to approve a change first in Chinese.", "在 Budget.xlsx 的 Costs 表里加两行：Lamp 40、Chair 90。先让我批准再加。", true),
  adds("A plain request runs without a card.", request, false),
  adds("A change to the open card gets a new card.", afterCard("Yes, but make the lamp 50."), true, 50),
];
export default cases;
