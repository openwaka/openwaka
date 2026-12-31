import type { Locale } from "./locale";

/** What a request to open a Doc says on the reader page, on the card for whoever decides, and to whoever asked. */

const en = {
  request: "Request access",
  sent: "If the document still exists and belongs to your team, someone who can share it has been asked.",
  notSent: "Could not send the request. Please retry.",
  someone: "A teammate",
  toCreator: (name: string, title: string) => `${name} wants to see your document “${title}”`,
  toAdmin: (name: string, title: string) => `${name} wants to see “${title}”. No current team member created it, so I’m asking the admins.`,
  allow: "Allow viewing", decline: "Don't allow", open: "Open document", answer: "Answer in Setall",
  shared: (title: string) => `“${title}” is now shared with you.`,
  allowed: (name: string, title: string) => `${name} can see “${title}”. You can change this under Share on its page, or ask me here.`,
  allowedActivity: (name: string, title: string) => `${name} can see “${title}”. You can change this under Share on its page.`,
  declined: (name: string, title: string) => `“${title}” was not shared. ${name} is not told.`,
  ended: "This request is no longer open. You can change who sees a document under Share on its page, or ask me here.",
  endedActivity: "This request is no longer open. You can change who sees a document under Share on its page.",
  live: (name: string, title: string) => `“${title}” shows live data, so check it before you share it. Add ${name} under Share on its page, or ask me here. Then press Allow viewing again to tell them.`,
  liveActivity: (name: string, title: string) => `“${title}” shows live data, so check it before you share it. Add ${name} under Share on its page, then press Allow viewing again to tell them.`,
  owner: (title: string) => `“${title}” shows data from a teammate's personal account. Only that teammate can share it with more people.`,
  forbidden: "Only the document's creator or a team admin can decide this.",
  failed: "That did not work. Try again.",
};
type Copy = typeof en;

export const DOC_ACCESS_COPY: Record<Locale, Copy> = {
  en,
  zh: {
    request: "申请查看",
    sent: "如果文档还在，并且属于你的团队，已经向能分享它的人发出申请。",
    notSent: "申请没有发出，请重试。",
    someone: "一位同事",
    toCreator: (name, title) => `${name}想查看你的文档「${title}」`,
    toAdmin: (name, title) => `${name}想查看文档「${title}」。它的创建者不在团队里，所以来问管理员。`,
    allow: "允许查看", decline: "不允许", open: "打开文档", answer: "在 Setall 里处理",
    shared: title => `「${title}」现在可以查看了。`,
    allowed: (name, title) => `${name}可以查看「${title}」。你可以在文档页的「分享」里修改，或在这里告诉我。`,
    allowedActivity: (name, title) => `${name}可以查看「${title}」。你可以在文档页的「分享」里修改。`,
    declined: (name, title) => `没有分享「${title}」，也不会通知${name}。`,
    ended: "这个申请已经失效。你可以在文档页的「分享」里修改谁能查看，或在这里告诉我。",
    endedActivity: "这个申请已经失效。你可以在文档页的「分享」里修改谁能查看。",
    live: (name, title) => `「${title}」包含实时数据，分享前需要你确认。请在文档页的「分享」里添加${name}，或在这里告诉我。添加后再点一次「允许查看」，我会通知对方。`,
    liveActivity: (name, title) => `「${title}」包含实时数据，分享前需要你确认。请在文档页的「分享」里添加${name}，添加后再点一次「允许查看」，我会通知对方。`,
    owner: title => `「${title}」包含同事个人账号的数据，只有这位同事能让更多人看到。`,
    forbidden: "只有文档创建者或团队管理员可以处理。",
    failed: "没有成功，请再试一次。",
  },
  "pt-BR": {
    request: "Solicitar acesso",
    sent: "Se o documento ainda existir e for da sua equipe, o pedido foi enviado a alguém que pode compartilhá-lo.",
    notSent: "Não foi possível enviar a solicitação. Tente novamente.",
    someone: "Alguém da equipe",
    toCreator: (name, title) => `${name} quer ver seu documento “${title}”`,
    toAdmin: (name, title) => `${name} quer ver “${title}”. Ninguém que está na equipe criou o documento, por isso pergunto aos administradores.`,
    allow: "Permitir visualização", decline: "Não permitir", open: "Abrir documento", answer: "Responder na Setall",
    shared: title => `“${title}” agora está compartilhado com você.`,
    allowed: (name, title) => `${name} pode ver “${title}”. Você pode mudar isso em Compartilhar, na página do documento, ou pedir para mim aqui.`,
    allowedActivity: (name, title) => `${name} pode ver “${title}”. Você pode mudar isso em Compartilhar, na página do documento.`,
    declined: (name, title) => `“${title}” não foi compartilhado. ${name} não recebe nenhum aviso.`,
    ended: "Esta solicitação não está mais aberta. Você pode mudar quem vê um documento em Compartilhar, na página dele, ou pedir para mim aqui.",
    endedActivity: "Esta solicitação não está mais aberta. Você pode mudar quem vê um documento em Compartilhar, na página dele.",
    live: (name, title) => `“${title}” mostra dados ao vivo, então confira antes de compartilhar. Adicione ${name} em Compartilhar, na página do documento, ou peça para mim aqui. Depois toque de novo em Permitir visualização para avisar.`,
    liveActivity: (name, title) => `“${title}” mostra dados ao vivo, então confira antes de compartilhar. Adicione ${name} em Compartilhar, na página do documento. Depois toque de novo em Permitir visualização para avisar.`,
    owner: title => `“${title}” mostra dados da conta pessoal de um colega. Só essa pessoa pode compartilhá-los com mais gente.`,
    forbidden: "Só quem criou o documento ou um administrador da equipe pode decidir isso.",
    failed: "Não funcionou. Tente novamente.",
  },
  de: {
    request: "Zugriff anfragen",
    sent: "Falls das Dokument noch existiert und zu Ihrem Team gehört, wurde jemand gefragt, der es freigeben kann.",
    notSent: "Die Anfrage konnte nicht gesendet werden. Bitte versuchen Sie es erneut.",
    someone: "Ein Teammitglied",
    toCreator: (name, title) => `${name} möchte Ihr Dokument „${title}“ sehen`,
    toAdmin: (name, title) => `${name} möchte „${title}“ sehen. Niemand im Team hat das Dokument erstellt, deshalb frage ich die Admins.`,
    allow: "Ansehen erlauben", decline: "Nicht erlauben", open: "Dokument öffnen", answer: "In Setall antworten",
    shared: title => `„${title}“ ist jetzt für Sie freigegeben.`,
    allowed: (name, title) => `${name} kann „${title}“ sehen. Ändern können Sie das auf der Seite des Dokuments unter „Teilen“, oder bitten Sie mich hier darum.`,
    allowedActivity: (name, title) => `${name} kann „${title}“ sehen. Ändern können Sie das auf der Seite des Dokuments unter „Teilen“.`,
    declined: (name, title) => `„${title}“ wurde nicht freigegeben. ${name} erfährt das nicht.`,
    ended: "Diese Anfrage ist nicht mehr offen. Wer ein Dokument sieht, ändern Sie auf seiner Seite unter „Teilen“, oder bitten Sie mich hier darum.",
    endedActivity: "Diese Anfrage ist nicht mehr offen. Wer ein Dokument sieht, ändern Sie auf seiner Seite unter „Teilen“.",
    live: (name, title) => `„${title}“ zeigt Live-Daten. Prüfen Sie sie vor dem Teilen: Fügen Sie ${name} auf der Seite des Dokuments unter „Teilen“ hinzu oder bitten Sie mich hier darum. Klicken Sie danach noch einmal auf „Ansehen erlauben“, damit ${name} Bescheid bekommt.`,
    liveActivity: (name, title) => `„${title}“ zeigt Live-Daten. Prüfen Sie sie vor dem Teilen: Fügen Sie ${name} auf der Seite des Dokuments unter „Teilen“ hinzu. Klicken Sie danach noch einmal auf „Ansehen erlauben“, damit ${name} Bescheid bekommt.`,
    owner: title => `„${title}“ zeigt Daten aus dem persönlichen Konto eines Teammitglieds. Nur diese Person kann sie mit weiteren Personen teilen.`,
    forbidden: "Nur die Person, die das Dokument erstellt hat, oder ein Teamadmin kann das entscheiden.",
    failed: "Das hat nicht geklappt. Versuchen Sie es erneut.",
  },
};

/** `ended` also stands for a Doc or a person that is gone. */
export type DocRequestState = "open" | "allowed" | "declined" | "ended";
export type DocRequestAnswer = DocRequestState | "live" | "owner" | "forbidden" | "failed";
/** Whether an answer ends the request. After any other the buttons stay. */
export const settlesDocRequest = (answer: DocRequestAnswer) => answer === "allowed" || answer === "declined" || answer === "ended";
/** Read fresh for every card. `name` is null for a person with no name and no address to show. */
export type DocRequestNames = { title: string; name: string | null; email: string | null };

/** What a card says after an answer. Someone who may not decide gets no names, only the answers that need none. */
export function docAccessText(
  state: DocRequestAnswer,
  names: Pick<DocRequestNames, "title" | "name"> | undefined,
  locale: Locale,
  surface: "chat" | "activity" = "chat",
): string {
  const { title, name } = names ?? { title: "", name: null };
  const copy = DOC_ACCESS_COPY[locale];
  const who = name ?? copy.someone;
  switch (state) {
    case "allowed": return surface === "activity" ? copy.allowedActivity(who, title) : copy.allowed(who, title);
    case "declined": return copy.declined(who, title);
    case "live": return surface === "activity" ? copy.liveActivity(who, title) : copy.live(who, title);
    case "owner": return copy.owner(title);
    case "ended": return surface === "activity" ? copy.endedActivity : copy.ended;
    case "forbidden": case "failed": return copy[state];
    case "open": return "";
  }
}
