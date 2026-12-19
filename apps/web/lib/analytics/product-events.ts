import { events as access } from "./catalog/access";
import { events as agent } from "./catalog/agent";
import { events as automations } from "./catalog/automations";
import { events as billing } from "./catalog/billing";
import { events as connections } from "./catalog/connections";
import { events as results } from "./catalog/results";

type Rule = "boolean" | "count" | "duration" | readonly string[];
type Catalog = Record<string, Record<string, Rule>>;
export const catalogs = [access, agent, automations, billing, connections, results] satisfies Catalog[];
export const productEvents = { ...access, ...agent, ...automations, ...billing, ...connections, ...results };
export type ProductEvent = keyof typeof productEvents;
export type ProductFields = Record<string, boolean | string | number | null | undefined>;

export function teamId(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

/** Only registered fields and closed values cross the SDK boundary. Never accept free-form strings. */
export function productProperties(name: ProductEvent, fields: ProductFields) {
  if (!Object.hasOwn(productEvents, name)) return;
  const safe: Record<string, boolean | string | number> = {};
  const rules: Record<string, Rule> = productEvents[name];
  for (const [key, rule] of Object.entries(rules)) {
    const value = fields[key];
    if (typeof rule !== "string") {
      if (typeof value === "string" && rule.includes(value)) safe[key] = value;
    } else if (rule === "boolean") {
      if (typeof value === "boolean") safe[key] = value;
    } else if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 &&
        value <= (rule === "duration" ? 604_800_000 : 1_000_000)) {
      safe[key] = value;
    }
  }
  return safe;
}
