import type { ApprovalMode } from "./approval-mode";
import type { Locale } from "./locale";

/** Shared by the team settings page and the approval card for changing the mode in chat. */
export const APPROVAL_MODE_COPY: Record<Locale, { label: string; kept: string; modes: Record<ApprovalMode, { name: string; note: string }> }> = {
  en: {
    label: "Approval mode",
    kept: "Tools set to Auto, Ask or Off individually stay as they are.",
    modes: {
      standard: { name: "Standard", note: "Waka asks before it sends, shares or deletes. Other changes run directly." },
      autonomous: { name: "Autonomous", note: "In chat and goal checks, Waka can send internally and delete recoverable items as requested. It asks before sending outside or to 10 or more people, paying, buying, refunding, publishing, sharing or deleting for good, and whenever it’s unsure. Each check uses a small amount of credits." },
      strict: { name: "Strict", note: "Waka asks before every change in a connected account, except saving a message draft. Automations can only make changes set to Auto or, on a schedule, approved." },
      manual: { name: "Manual", note: "Waka asks before every change in a connected account, drafts included, and cards no longer offer to always approve. Automations can only make changes set to Auto. On a schedule, they can also ask their creator in a private chat." },
    },
  },
  zh: {
    label: "审批模式",
    kept: "单独设为自动、询问或关闭的工具保持不变。",
    modes: {
      standard: { name: "标准", note: "发送、共享或删除前，Waka 会先询问。其他更改直接执行。" },
      autonomous: { name: "自主", note: "聊天和目标检查时，Waka 可按你的要求向公司内部发送消息、删除可恢复的内容。对外发送、发给 10 人及以上、付款、退款、购买、发布、共享、永久删除或拿不准时，都会先问你。每次判断会消耗少量积分。" },
      strict: { name: "严格", note: "在已连接账号中做任何更改前，Waka 都会询问，保存消息草稿除外。自动任务只能执行设为自动的更改，按时间运行的还可以执行已批准的更改。" },
      manual: { name: "手动", note: "在已连接账号中做任何更改前，Waka 都会询问，包括保存草稿，审批卡片也不再提供“始终允许”。自动任务只能执行设为自动的更改，按时间运行的还可以在私聊里询问创建人。" },
    },
  },
  "pt-BR": {
    label: "Modo de aprovação",
    kept: "As ferramentas definidas individualmente como Auto, Perguntar ou Desativar não mudam.",
    modes: {
      standard: { name: "Padrão", note: "A Waka pergunta antes de enviar, compartilhar ou excluir. As outras alterações são feitas diretamente." },
      autonomous: { name: "Autônomo", note: "No chat e nas verificações de metas, a Waka pode enviar mensagens internas e excluir itens recuperáveis a seu pedido. Ela pergunta antes de enviar para fora ou para 10 pessoas ou mais, pagar, comprar, reembolsar, publicar, compartilhar ou excluir de vez e sempre que tiver dúvidas. Cada verificação consome uma pequena quantidade de créditos." },
      strict: { name: "Rigoroso", note: "A Waka pergunta antes de cada alteração em uma conta conectada, exceto ao salvar um rascunho de mensagem. As automações só podem fazer alterações que estejam em Auto ou, nas agendadas, aprovadas." },
      manual: { name: "Manual", note: "A Waka pergunta antes de cada alteração em uma conta conectada, incluindo rascunhos, e os cartões não oferecem mais aprovar sempre. As automações só podem fazer alterações que estejam em Auto. As agendadas também podem perguntar a quem as criou, no chat particular." },
    },
  },
  de: {
    label: "Freigabemodus",
    kept: "Einzeln auf Auto, Fragen oder Aus gesetzte Tools bleiben unverändert.",
    modes: {
      standard: { name: "Standard", note: "Waka fragt, bevor es etwas sendet, teilt oder löscht. Andere Änderungen laufen direkt." },
      autonomous: { name: "Autonom", note: "Im Chat und bei Zielprüfungen kann Waka auf Wunsch intern senden und wiederherstellbare Daten löschen. Bei externem Versand, ab 10 Empfängern, bei Zahlungen, Käufen, Erstattungen, Veröffentlichungen, Freigaben, endgültigem Löschen und im Zweifel fragt Waka zuerst. Jede Prüfung verbraucht eine kleine Menge Credits." },
      strict: { name: "Streng", note: "Waka fragt vor jeder Änderung in einem verbundenen Konto, außer beim Speichern eines Nachrichtenentwurfs. Automatisierungen können nur Änderungen vornehmen, die auf Auto stehen oder bei geplanten freigegeben sind." },
      manual: { name: "Manuell", note: "Waka fragt vor jeder Änderung in einem verbundenen Konto, auch bei Entwürfen, und Karten bieten keine dauerhafte Freigabe mehr an. Automatisierungen können nur Änderungen vornehmen, die auf Auto stehen. Geplante können auch die Person, die sie erstellt hat, im privaten Chat fragen." },
    },
  },
};
