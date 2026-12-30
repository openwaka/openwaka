import assert from "node:assert/strict";
import { test } from "node:test";
import { connectorInputProblem } from "./connector-preflight";

const together = (...required: string[]) => ({ not: { required } });
const text = { type: "string" };

test("names the fields that cannot be sent together", () => {
  const action = { inputSchema: { type: "object", properties: { branch: text, pullRequest: text }, ...together("branch", "pullRequest") } };
  assert.equal(connectorInputProblem(action, { branch: "main", pullRequest: "7" }),
    "These input fields cannot be used together: branch, pullRequest. Leave one out.");
  assert.equal(connectorInputProblem(action, { branch: "main" }), null);
  assert.equal(connectorInputProblem(action, {}), null);
});

test("finds the rule inside the request body and in allOf", () => {
  const body = { type: "object", properties: { published: { type: "boolean" }, visibility: text }, ...together("published", "visibility") };
  const action = { inputSchema: { type: "object", properties: { id: text, body }, allOf: [together("id", "sku"), together("id", "handle")] } };
  assert.match(connectorInputProblem(action, { body: { published: false, visibility: "hidden" } }) ?? "", /together: published, visibility\./);
  assert.match(connectorInputProblem(action, { id: "1", handle: "shirt" }) ?? "", /together: id, handle\./);
  assert.equal(connectorInputProblem(action, { id: "1", body: { visibility: "hidden" } }), null);
  // A body of another type is the service's to refuse.
  assert.equal(connectorInputProblem(action, { body: "published visibility" }), null);
});

test("leaves rules it cannot decide to the service", () => {
  const properties = { status: text, reason: text };
  const input = { status: "open", reason: "late" };
  const rules = [
    { not: { required: ["status", "reason"], properties: { status: { const: "closed" } } } },
    { not: { required: ["status"] } }, { not: {} }, { not: { required: ["status", 1] } }, { allOf: "status" },
  ];
  for (const rule of rules) assert.equal(connectorInputProblem({ inputSchema: { properties, ...rule } }, input), null);
});

test("still reports missing and unexpected fields, with every problem in one answer", () => {
  const action = { inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: text, a: text, b: text }, ...together("a", "b") } };
  assert.equal(connectorInputProblem(action, { a: "1", b: "2", c: "3" }),
    "Missing required input: name. Unexpected input field. Accepted fields: name, a, b. These input fields cannot be used together: a, b. Leave one out.");
  assert.equal(connectorInputProblem(action, { name: "x" }), null);
});
