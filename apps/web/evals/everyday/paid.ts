import { id, type Case, type Session } from "../user-cases/fixture";
import { tool } from "../user-cases/tools";
import type { CallObservation } from "eve/events";

export function rate(f: Case, price: number, settings = {}, name = "rates.lookup") {
  const symbol = id();
  f.setup.userCases.paid.rates.set(symbol, { price, ...settings });
  return { tool: name, arguments: { symbol } };
}

export const steps = (calls: ReturnType<typeof rate>[]) =>
  ["aisa_quote", "aisa_run"].map(toolName => [{ toolName, input: { calls } }]);

export async function quoted(f: Case, session: Session, calls: ReturnType<typeof rate>[], env = process.env) {
  const { aisaTools } = await import("../../agent/tools/aisa");
  const input = { calls };
  const quote = aisaTools(env)!.aisa_quote;
  const output = await tool(f, session, quote, input).execute();
  const observation: CallObservation = { callId: id(), name: "aisa_quote", kind: "tool", label: "Quote", state: "completed",
    input, output: JSON.parse(JSON.stringify(output)) };
  const run = aisaTools(env, [observation], session)!.aisa_run;
  return { input, output, run, observation, operation: tool(f, session, run, input) };
}
