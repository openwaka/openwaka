import { record } from "./tool-support";

const providers = new Set([
  "aisa", "dataforseo", "semrush", "similarweb", "serpapi", "serper", "keepa", "tikhub", "apify", "google",
  "apollo", "cnpja", "waveinflu", "fastmoss", "linkfox", "crawl4ai", "adyntel", "blitzapi", "findymail",
  "hunter", "influencersclub", "leadmagic", "upspring",
]);

function shorten(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

function lookupLabel(tool: string) {
  const words = tool
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .replace(/^(?:get|post|put|delete|patch|task)[\s_.:-]+/, "")
    .split(/[\s_.:-]+/)
    .filter(word => word && !providers.has(word) && !/^(?:labs|apis?|live|legacy|v\d+|fetch|get|handler|[a-f0-9]{6})$/.test(word));
  const label = words.join(" ").replace(/^domain organic keywords$/, "organic keywords").replace(/^web markdown$/, "web page").replace(/\b(?:ai|seo)\b/g, word => word.toUpperCase());
  return label ? shorten(label[0].toUpperCase() + label.slice(1), 42) : "Data lookup";
}

function displayValue(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const text = String(value).replace(/\s+/g, " ").trim();
  if (/[{}]|"\s*:|^\[.*\]$/.test(text)) return "";
  if (/^https?:\/\//i.test(text)) {
    const url = URL.parse(text);
    return url ? url.host + (url.pathname === "/" ? "" : url.pathname) : "";
  }
  return text;
}

function contentText(value: unknown) {
  if (!Array.isArray(value)) return "";
  for (const item of value) {
    const text = displayValue(record(item)?.text);
    if (text) return text;
  }
  return "";
}

function listPreview(values: unknown, noun: string) {
  if (!Array.isArray(values) || !values.length) return "";
  const sample = values.slice(0, 2).map(displayValue).filter(Boolean).map(word => shorten(word, 32));
  if (sample.length && sample.length < values.length) sample.push("…");
  return `${values.length} ${noun}${values.length === 1 ? "" : "s"}` + (sample.length ? ` (${sample.join(", ")})` : "");
}

export function aisaLookupSummary(call: { tool: string; arguments: Record<string, unknown> }) {
  const args = call.arguments;
  const body = Array.isArray(args.body) ? record(args.body[0]) : record(args.body);
  // The task_* tools wrap their arguments in body.input.
  const input = record(body?.input);
  const value = (key: string) => args[key] ?? body?.[key] ?? input?.[key];
  const field = (...keys: string[]) => keys.map(key => displayValue(value(key))).find(Boolean);
  const source = field("assistant", "platform");
  const target = listPreview(value("targets"), "target")
    || field("domain", "target", "url", "site", "company", "ticker", "symbol", "asin", "username", "handle", "channel");
  const query = listPreview(value("keywords"), "keyword")
    || field("keyword", "q", "query", "search_query", "topic", "prompt")
    || contentText(value("content"));
  const region = field("location_name", "database", "country", "gl", "region", "location_code");
  const language = field("language_code", "hl");
  const details = [source, target, query, region, language].filter(Boolean).join(" · ");
  // Leave room for five prices, the heading and the remaining count in WhatsApp's 1,024-character button body.
  return shorten([lookupLabel(call.tool), details].filter(Boolean).join(" — "), 150);
}
