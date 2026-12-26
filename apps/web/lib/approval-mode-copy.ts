import type { ApprovalMode } from "./approval-mode";
import type { Locale } from "./locale";

/** Shared by the team settings page and the approval card for changing the mode in chat. */
export const APPROVAL_MODE_COPY: Record<Locale, { label: string; kept: string; modes: Record<ApprovalMode, { name: string; note: string }> }> = {
  en: {
    label: "Approval mode",
    kept: "Tools set to Auto, Ask or Off individually stay as they are.",
    modes: {
      standard: { name: "Standard", note: "Waka asks before it sends, shares or deletes. Other changes run directly." },
      autonomous: { name: "Autonomous", note: "Waka sends and deletes what you ask for, including in goal checks. It asks first about payments, publishing, sharing, mass sends, anything it can’t restore and anything it’s unsure about." },
      strict: { name: "Strict", note: "Waka asks before every change in a connected account, except saving a message draft. Automations can only make changes set to Auto or, on a schedule, approved in advance." },
      manual: { name: "Manual", note: "Waka asks before every change in a connected account, drafts included, and cards no longer offer to always approve. Automations cannot make changes that are not set to Auto." },
    },
  },
  zh: {
    label: "审批模式",
    kept: "单独设为自动、询问或关闭的工具保持不变。",
    modes: {
      standard: { name: "标准", note: "发送、共享或删除前，Waka 会先询问。其他更改直接执行。" },
      autonomous: { name: "自主", note: "你明确要求发送或删除的内容，Waka 会直接处理，自动检查目标时也一样。涉及付款、发布、共享、群发、无法恢复的操作，或拿不准时，Waka 会先问你。" },
      strict: { name: "严格", note: "在已连接账号中做任何更改前，Waka 都会询问，保存消息草稿除外。自动任务只能执行设为自动的更改，按时间运行的还可以执行提前批准的更改。" },
      manual: { name: "手动", note: "在已连接账号中做任何更改前，Waka 都会询问，包括保存草稿，审批卡片也不再提供“始终允许”。自动任务无法执行未设为自动的更改。" },
    },
  },
  "pt-BR": {
    label: "Modo de aprovação",
    kept: "As ferramentas definidas individualmente como Auto, Perguntar ou Desativar não mudam.",
    modes: {
      standard: { name: "Padrão", note: "A Waka pergunta antes de enviar, compartilhar ou excluir. As outras alterações são feitas diretamente." },
      autonomous: { name: "Autônomo", note: "A Waka envia e exclui o que você pede, inclusive ao verificar metas. Ela pergunta antes de pagar, publicar, compartilhar, enviar em massa ou fazer algo que não possa desfazer, e sempre que tiver dúvidas." },
      strict: { name: "Rigoroso", note: "A Waka pergunta antes de cada alteração em uma conta conectada, exceto ao salvar um rascunho de mensagem. As automações só podem fazer alterações que estejam em Auto ou, nas agendadas, aprovadas antes." },
      manual: { name: "Manual", note: "A Waka pergunta antes de cada alteração em uma conta conectada, incluindo rascunhos, e os cartões não oferecem mais aprovar sempre. As automações não podem fazer alterações que não estejam em Auto." },
    },
  },
  de: {
    label: "Freigabemodus",
    kept: "Einzeln auf Auto, Fragen oder Aus gesetzte Tools bleiben unverändert.",
    modes: {
      standard: { name: "Standard", note: "Waka fragt, bevor es etwas sendet, teilt oder löscht. Andere Änderungen laufen direkt." },
      autonomous: { name: "Autonom", note: "Waka sendet und löscht auf Ihren Wunsch auch bei Zielprüfungen selbstständig. Bei Zahlungen, Veröffentlichungen, Freigaben, Massenversand, unwiderruflichen Änderungen und im Zweifel fragt Waka zuerst." },
      strict: { name: "Streng", note: "Waka fragt vor jeder Änderung in einem verbundenen Konto, außer beim Speichern eines Nachrichtenentwurfs. Automatisierungen können nur Änderungen vornehmen, die auf Auto stehen oder bei geplanten vorab freigegeben sind." },
      manual: { name: "Manuell", note: "Waka fragt vor jeder Änderung in einem verbundenen Konto, auch bei Entwürfen, und Karten bieten keine dauerhafte Freigabe mehr an. Automatisierungen können keine Änderungen vornehmen, die nicht auf Auto stehen." },
    },
  },
};
