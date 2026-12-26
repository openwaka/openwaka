import type { ConnectionAccount } from "@waka/db";

import { ReviewTooLong } from "@waka/protocol/approval-copy";
import type { Locale } from "../../lib/locale";
import { serviceName } from "../../lib/service-name";
import { shownPart } from "@waka/protocol/shown-part";
import { connectorToolName } from "./connector-approval";
import { cardText, reviewText, singlePrompt } from "./connector-approval-copy";
import type { ConsentFields } from "./scheduled-consent";
import { consentLines } from "./scheduled-consent-copy";

const heading: Record<Locale, (title: string) => string> = {
  en: title => `“${title}” has a step that needs your approval`,
  zh: title => `「${title}」有一步需要你批准`,
  "pt-BR": title => `“${title}” tem uma etapa que precisa da sua aprovação`,
  de: title => `„${title}“: Ein Schritt braucht eine Genehmigung`,
};
const covers: Record<Locale, string> = {
  en: "“Always for this task” lets every later run do this without asking:",
  zh: "选「这个任务以后都允许」，以后每次运行都会直接做这件事，不再问你：",
  "pt-BR": "“Sempre nesta tarefa” permite que cada execução futura faça isto sem perguntar:",
  de: "„Bei Aufgabe immer“ erlaubt jeder späteren Ausführung Folgendes ohne Nachfrage:",
};
const waits: Record<Locale, [shared: string, own: string]> = {
  en: ["If you write something else first, or don't answer within 24 hours, I'll skip this step.", "Without an answer within 24 hours, I'll skip this step."],
  zh: ["如果你先发了别的消息，或 24 小时内没回复，我会跳过这一步。", "24 小时内没回复，我会跳过这一步。"],
  "pt-BR": ["Se você escrever outra coisa antes ou não responder em 24 horas, pularei esta etapa.", "Sem resposta em 24 horas, pularei esta etapa."],
  de: ["Bei einer anderen Nachricht oder ohne Antwort innerhalb von 24 Stunden überspringe ich diesen Schritt.", "Ohne Antwort innerhalb von 24 Stunden überspringe ich diesen Schritt."],
};

/**
 * The card about one step of a run. It always names the app and the action, since "Always for this task" allows it for good. It drops what the person can do without before it gives up: first how long it waits,
 * then the offer to approve the step for the task. Throws when even the step itself cannot be shown.
 */
export function askCard(item: Parameters<typeof singlePrompt>[0] & { language: Locale }, channel: string, action: Record<string, unknown>, actionId: string,
  account: Pick<ConnectionAccount, "provider" | "label" | "scope" | "sharedBy">, { title, always, shared }: { title: string; always: ConsentFields | null; shared: boolean }) {
  const locale = item.language;
  const top = heading[locale](cardText(title, channel).replace(/\s+/g, " ").trim().slice(0, 120));
  const tool = [serviceName(account.provider), connectorToolName(action, actionId)].map(name => cardText(name, channel)).join(" · ");
  const offer = always ? [covers[locale], ...consentLines({ ...always, action, actionId, account }, locale, channel).slice(1)] : [];
  const wait = [waits[locale][shared ? 0 : 1]];
  const render = (bottom: string[]) => singlePrompt({ ...item, frame: { top, tool, bottom } }, channel, action);
  const shown = (bottom: string[], offered: boolean) => {
    const prompt = render(bottom);
    return { prompt, always: offered, ...(shownPart(prompt) && { review: reviewText(item) }) };
  };
  for (const bottom of [[...offer, ...wait], offer]) {
    try {
      return shown(bottom, offer.length > 0);
    } catch (error) {
      if (!(error instanceof ReviewTooLong)) throw error;
    }
  }
  return shown([], false);
}
