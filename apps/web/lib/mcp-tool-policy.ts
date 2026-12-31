import type { McpAnnotations } from "@waka/connector-client/mcp";

/** Runs without asking. A server that also marks the tool as destructive contradicts itself, so that is no read. */
export function isMcpRead({ readOnlyHint, destructiveHint }: McpAnnotations = {}) {
  return readOnlyHint === true && destructiveHint !== true;
}

/** What a tool that nobody set does. "auto" runs a read, and any other call once the person asked for it. Nothing tells whether a server can restore what a tool destroys. */
export function defaultMcpToolMode(annotations: McpAnnotations = {}) {
  return annotations.destructiveHint === true ? "ask" : "auto";
}

/** A provider's hints describe possible effects. They do not grant access or establish the price of a call. */
export function pluginToolImpact(annotations: McpAnnotations = {}): "read" | "write" | "destructive" | "unknown" {
  if (annotations.destructiveHint) return "destructive";
  if (isMcpRead(annotations)) return "read";
  return annotations.readOnlyHint === false ? "write" : "unknown";
}
