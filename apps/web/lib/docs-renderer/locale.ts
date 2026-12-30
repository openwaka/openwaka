import type { DocLocale } from "./page-shell";

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

/**
 * Pick UI chrome language ("Contents", "Copy", footnotes) from the document itself first so an English report
 * published by a Chinese-locale user still gets English reader chrome, while Portuguese users get pt-BR chrome.
 */
export function detectDocLocale(title: string, markdown: string, fallbackLocale?: string | null): DocLocale {
  if (CJK_RE.test(title) || CJK_RE.test(markdown)) return "zh";
  if (fallbackLocale === "pt-BR") return "pt-BR";
  if (fallbackLocale === "de") return "de";
  return "en";
}
