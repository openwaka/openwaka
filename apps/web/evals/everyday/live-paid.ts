import type { Live } from "../user-cases/live";
import { record, type Fields } from "../slack/assertions";

export function catalog(f: Live, name: string, description: string, properties: Fields, price: number,
  read: (input: Fields) => Fields | undefined, partial = false) {
  const paid = f.setup.userCases.paid, start = paid.calls.length;
  const schema = { name, description, has_full_schema: true,
    arguments_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false } };
  paid.fixtures.set("live", { schema, price, read, partial });
  f.allow("aisa_run");
  const operations = () => paid.calls.slice(start);
  const inputs = (op: string) => operations().filter(c => c.name === op).flatMap(c => c.arguments.calls)
    .map(c => ({ tool: c.tool as string, input: record(c.arguments) }));
  return {
    operations: () => operations().map(c => c.name),
    quotes: () => inputs("batch_quote"),
    uses: () => inputs("batch_use"),
    billed: () => f.calls.filter(c => c.name === "aisa_run" && c.status === "completed")
      .reduce((sum, c) => sum + Number(record(c.output).billedMicros), 0),
  };
}
