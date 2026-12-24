import type { Locale } from "../../lib/locale";
import { chunkPlainText } from "./slack-markdown";

export const reviewModalCopy: Record<Locale, { title: string; close: string; loading: string; failed: string }> = {
  en: { title: "Full content", close: "Close", loading: "Loading…", failed: "The full content could not be opened. Try again." },
  zh: { title: "完整内容", close: "关闭", loading: "正在加载…", failed: "无法打开完整内容，请重试。" },
  "pt-BR": { title: "Conteúdo completo", close: "Fechar", loading: "Carregando…", failed: "Não foi possível abrir o conteúdo completo. Tente de novo." },
  de: { title: "Vollständiger Inhalt", close: "Schließen", loading: "Wird geladen…", failed: "Der vollständige Inhalt konnte nicht geöffnet werden. Versuchen Sie es erneut." },
};

export function noticeModal(text: string, locale: Locale) {
  const { title, close } = reviewModalCopy[locale];
  return modal([text], title, close);
}

function modal(texts: string[], title: string, close: string) {
  return {
    type: "modal", title: { type: "plain_text", text: title }, close: { type: "plain_text", text: close },
    blocks: texts.map(text => ({ type: "section", text: { type: "plain_text", text } })),
  };
}

// https://docs.slack.dev/reference/block-kit/blocks and /reference/methods/views.open
const MAX_BLOCKS = 100;
const MAX_TEXT = 3_000;
const MAX_VIEW_BYTES = 240_000;

/** Text as a read-only modal. Null when it is empty or Slack cannot hold all of it, never a clipped version. */
export function reviewModal(text: string, locale: Locale) {
  if (!text.trim()) return null;
  let sections = chunkPlainText(text);
  // Slack may count an emoji as two characters.
  if (sections.some(section => section.length > MAX_TEXT)) sections = chunkPlainText(text, MAX_TEXT / 2);
  const { title, close } = reviewModalCopy[locale];
  const view = modal(sections, title, close);
  // Slack does not say how it measures other scripts, so assume the longest form, \uXXXX.
  const bytes = JSON.stringify(view).replace(/[^\x00-\x7f]/g, "xxxxxx").length;
  return sections.length <= MAX_BLOCKS && bytes <= MAX_VIEW_BYTES ? view : null;
}
