import type { Locale } from "./locale";

type Examples = Readonly<Record<Locale, readonly string[]>>;

const mail = (app: string): Examples => ({
  en: [
    `When a customer emails my ${app}, summarize it and tell me if it needs a reply.`,
    `When an invoice arrives in my ${app}, tell me the amount and the due date.`,
    `When an email in my ${app} sounds urgent or upset, let me know.`,
  ],
  zh: [
    `有客户给我的 ${app} 发邮件时，帮我总结内容，并告诉我要不要回复。`,
    `我的 ${app} 收到账单或发票时，告诉我金额和付款截止日期。`,
    `我的 ${app} 里有语气着急或不满的邮件时，提醒我。`,
  ],
  "pt-BR": [
    `Quando um cliente enviar um e-mail para o meu ${app}, resuma a mensagem e diga se preciso responder.`,
    `Quando chegar uma fatura no meu ${app}, me diga o valor e o vencimento.`,
    `Quando um e-mail no meu ${app} parecer urgente ou vier de alguém insatisfeito, me avise.`,
  ],
  de: [
    `Wenn ein Kunde an mein ${app}-Konto schreibt, fasse die E-Mail zusammen und sag mir, ob ich antworten muss.`,
    `Wenn in meinem ${app}-Konto eine Rechnung eingeht, nenne mir Betrag und Fälligkeit.`,
    `Wenn eine E-Mail in meinem ${app}-Konto dringend oder verärgert klingt, gib mir Bescheid.`,
  ],
});

const files = (app: string): Examples => ({
  en: [
    `When someone adds a file to a folder in my ${app}, tell me what it is about.`,
    `When a file in my ${app} contracts folder is updated, tell me which one.`,
  ],
  zh: [
    `有人往我 ${app} 的某个文件夹里添加文件时，告诉我文件讲了什么。`,
    `我 ${app} 里的合同文件夹有文件更新时，告诉我是哪一份。`,
  ],
  "pt-BR": [
    `Quando alguém adicionar um arquivo a uma pasta do meu ${app}, me diga do que se trata.`,
    `Quando um arquivo da pasta de contratos do meu ${app} for atualizado, me diga qual foi.`,
  ],
  de: [
    `Wenn jemand in einem Ordner in meinem ${app} eine Datei ablegt, sag mir, worum es darin geht.`,
    `Wenn in meinem ${app} eine Datei im Vertragsordner geändert wird, sag mir, welche.`,
  ],
});

/**
 * What Waka can watch for right after an account is connected, by catalog service ID: requests for the service page and a
 * hint for the model in chat. Push services (GitHub, Stripe, Shopify) are left out: the provider cannot deliver their events yet.
 */
const EXAMPLES: Readonly<Record<string, Examples>> = {
  gmail: mail("Gmail"),
  outlook: mail("Outlook"),
  googledrive: files("Google Drive"),
  one_drive: files("OneDrive"),
  googlecalendar: {
    en: [
      "When someone books a meeting in my Google Calendar, tell me who is coming and what to prepare.",
      "When a meeting in my Google Calendar is moved or canceled, let me know.",
    ],
    zh: [
      "我的 Google 日历里有新会议时，告诉我谁参加、要准备什么。",
      "我的 Google 日历里有会议改期或取消时，提醒我。",
    ],
    "pt-BR": [
      "Quando alguém marcar uma reunião no meu Google Agenda, me diga quem vai participar e o que preparar.",
      "Quando uma reunião no meu Google Agenda for remarcada ou cancelada, me avise.",
    ],
    de: [
      "Wenn jemand einen Termin in meinem Google Kalender bucht, sag mir, wer teilnimmt und was ich vorbereiten soll.",
      "Wenn ein Termin in meinem Google Kalender verschoben oder abgesagt wird, gib mir Bescheid.",
    ],
  },
  googlesheets: {
    en: [
      "When a new order is added to my Google Sheets order list, send me a one-line summary.",
      "When a new lead is added to my Google Sheets lead list, tell me if it is worth a call.",
    ],
    zh: [
      "我的 Google 表格订单表新增订单时，用一句话告诉我。",
      "我的 Google 表格线索表新增客户时，告诉我值不值得打电话跟进。",
    ],
    "pt-BR": [
      "Quando um novo pedido entrar na minha planilha de pedidos do Google Sheets, me mande um resumo de uma linha.",
      "Quando um novo lead entrar na minha planilha de leads do Google Sheets, me diga se vale a pena ligar.",
    ],
    de: [
      "Wenn in meiner Google-Sheets-Bestellliste eine neue Bestellung steht, fasse sie mir in einem Satz zusammen.",
      "Wenn in meiner Google-Sheets-Kontaktliste ein neuer Lead steht, sag mir, ob sich ein Anruf lohnt.",
    ],
  },
  notion: {
    en: [
      "When a page is added to my Notion task database, summarize it for me.",
      "When a page in my Notion project database is updated, tell me where the project stands.",
    ],
    zh: [
      "我的 Notion 任务数据库新增页面时，帮我总结一下。",
      "我的 Notion 项目数据库有页面更新时，告诉我项目进展到哪一步。",
    ],
    "pt-BR": [
      "Quando uma página for adicionada ao meu banco de dados de tarefas no Notion, faça um resumo para mim.",
      "Quando uma página do meu banco de dados de projetos no Notion for atualizada, me diga em que pé está o projeto.",
    ],
    de: [
      "Wenn in meiner Notion-Aufgabendatenbank eine Seite hinzukommt, fasse sie für mich zusammen.",
      "Wenn in meiner Notion-Projektdatenbank eine Seite geändert wird, sag mir, wo das Projekt steht.",
    ],
  },
  airtable: {
    en: [
      "When a customer is added to my Airtable base, summarize the record for me.",
      "When an order in my Airtable base changes, tell me its current status.",
    ],
    zh: [
      "我的 Airtable 新增客户记录时，帮我总结一下。",
      "我的 Airtable 里有订单变动时，告诉我它现在的状态。",
    ],
    "pt-BR": [
      "Quando um cliente for adicionado à minha base do Airtable, resuma o registro para mim.",
      "Quando um pedido na minha base do Airtable mudar, me diga o status atual.",
    ],
    de: [
      "Wenn in meiner Airtable-Base ein Kunde hinzukommt, fasse den Eintrag für mich zusammen.",
      "Wenn sich eine Bestellung in meiner Airtable-Base ändert, nenne mir den aktuellen Status.",
    ],
  },
  github: {
    en: [
      "When an issue is opened in my GitHub repository, summarize it for me.",
      "When a pull request is opened in my GitHub repository, tell me what it changes.",
    ],
    zh: [
      "我的 GitHub 仓库有新 issue 时，帮我总结内容。",
      "我的 GitHub 仓库有新的 pull request 时，告诉我它改了什么。",
    ],
    "pt-BR": [
      "Quando uma issue for aberta no meu repositório do GitHub, faça um resumo para mim.",
      "Quando um pull request for aberto no meu repositório do GitHub, me diga o que ele muda.",
    ],
    de: [
      "Wenn in meinem GitHub-Repository ein Issue eröffnet wird, fasse es für mich zusammen.",
      "Wenn in meinem GitHub-Repository ein Pull Request eröffnet wird, sag mir, was er ändert.",
    ],
  },
};

export function appEventExamples(service: string, locale: Locale): readonly string[] {
  return Object.hasOwn(EXAMPLES, service) ? EXAMPLES[service][locale] : [];
}
