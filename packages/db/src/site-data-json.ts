type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

// Eve validates the raw tool result before JSON.stringify can convert driver objects.
export function siteDataRow(row: Record<string, unknown>) {
  const ancestors = new Set<object>([row]);

  function fields(object: object): Record<string, JsonValue> {
    return Object.fromEntries(Object.entries(object)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, normalize(value)]));
  }

  function normalize(value: unknown): JsonValue {
    if (value === null || typeof value === "boolean" || typeof value === "string") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
    if (typeof value === "bigint") return String(value);
    if (typeof value !== "object" || ancestors.has(value)) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (value instanceof Uint8Array)
      return "\\x" + Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex");

    ancestors.add(value);
    try {
      if (Array.isArray(value)) return Array.from(value, normalize);
      if ("toPostgres" in value && typeof value.toPostgres === "function") return String(value.toPostgres());
      if ("toJSON" in value && typeof value.toJSON === "function") return normalize(value.toJSON());
      return fields(value);
    } finally {
      ancestors.delete(value);
    }
  }

  return fields(row);
}
