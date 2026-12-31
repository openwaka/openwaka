import { OomolConnectorError } from "@waka/connector-client";
import { GOOGLE_COMMENTS_SERVICE, googleCommentSource, markConnectionExpired, type GoogleCommentJob, type GoogleCommentSource } from "@waka/db";

import { appProject } from "./app-subscriptions";
import { emailLocale, type Locale } from "./locale";
import { notifyConnectorExpired } from "./notification-emails";
import { consoleUrl } from "./org-link";

// What Waka writes under a comment on a Google file, for the agent and for the page where a person reviews an answer.

/** Longer answers are cut in the comment and sent in full to web chat. */
export const MAX_REPLY = 3000;

export const commentCopy = {
  en: { working: "Working on it…", approve: "I need your approval. Open web chat to decide.", expired: "I stopped waiting, so this may not be finished. See web chat for what was done, or ask me again.", failed: "I couldn’t finish this. Ask me again in web chat.", busy: "Your team has too many requests running. Try again in a few minutes.",
    card: "You asked me this in a comment on this file. I need your approval to go on.", review: "I sent you the answer in web chat, because people outside your team may be able to open this file.",
    more: "… The full answer is in web chat.", confirm: "Review and post", posted: "I couldn’t confirm that this answer appears in the file, so here it is.",
    private: "People outside your team may be able to open this file, so the answer is not in the comments yet.",
    blocked: "You asked me something in a comment on this file, but I couldn’t reply there. Check that your Google Drive account is connected with full access, or ask me here." },
  zh: { working: "正在处理…", approve: "需要你批准，请打开网页聊天处理。", expired: "我没有等到结果，这件事可能没有做完。请到网页聊天里看看做到了哪一步，还需要的话请再问我一次。", failed: "这次没能完成，请在网页聊天里再问一次。", busy: "你的团队正在运行的请求太多，请过几分钟再试。",
    card: "你在这个文件的评论里让我做这件事，需要你批准才能继续。", review: "团队以外的人可能打得开这个文件，所以我把答案发到了你的网页聊天里。",
    more: "……完整答案在你的网页聊天里。", confirm: "查看并发布", posted: "无法确认答案是否已经显示在文件里，所以在这里也发你一份。",
    private: "团队以外的人可能打得开这个文件，所以答案还没有发到评论里。",
    blocked: "你在这个文件的评论里问了我，但我没能在那里回复。请检查 Google Drive 账号是否以完整权限连接，或者直接在这里问我。" },
  "pt-BR": { working: "Estou cuidando disso…", approve: "Preciso da sua aprovação. Abra o chat na web para decidir.", expired: "Parei de esperar, então isto pode não estar concluído. Veja no chat na web o que foi feito ou peça de novo.", failed: "Não consegui concluir. Peça de novo no chat na web.", busy: "Sua equipe tem pedidos demais em andamento. Tente de novo em alguns minutos.",
    card: "Você me pediu isto em um comentário deste arquivo. Preciso da sua aprovação para continuar.", review: "Enviei a resposta no chat na web, porque pessoas de fora da equipe podem abrir este arquivo.",
    more: "… A resposta completa está no chat na web.", confirm: "Revisar e publicar", posted: "Não consegui confirmar se a resposta aparece no arquivo, então ela está aqui.",
    private: "Pessoas de fora da equipe podem abrir este arquivo, então a resposta ainda não está nos comentários.",
    blocked: "Você me perguntou algo em um comentário deste arquivo, mas não consegui responder lá. Verifique se sua conta do Google Drive está conectada com acesso total ou pergunte aqui." },
  de: { working: "Ich kümmere mich darum …", approve: "Ich brauche Ihre Freigabe. Öffnen Sie dafür den Webchat.", expired: "Ich habe nicht länger gewartet, daher ist dies vielleicht nicht abgeschlossen. Im Webchat sehen Sie, was erledigt wurde. Fragen Sie bei Bedarf noch einmal.", failed: "Das konnte ich nicht abschließen. Fragen Sie mich noch einmal im Webchat.", busy: "In Ihrem Team laufen gerade zu viele Anfragen. Versuchen Sie es in ein paar Minuten noch einmal.",
    card: "Darum haben Sie mich in einem Kommentar zu dieser Datei gebeten. Ich brauche Ihre Freigabe, um weiterzumachen.", review: "Ich habe Ihnen die Antwort im Webchat geschickt, weil Personen außerhalb Ihres Teams diese Datei möglicherweise öffnen können.",
    more: "… Die vollständige Antwort steht im Webchat.", confirm: "Prüfen und veröffentlichen", posted: "Ich konnte nicht bestätigen, dass die Antwort in der Datei erscheint. Hier ist sie.",
    private: "Personen außerhalb Ihres Teams können diese Datei möglicherweise öffnen. Die Antwort steht deshalb noch nicht in den Kommentaren.",
    blocked: "Sie haben mich in einem Kommentar zu dieser Datei etwas gefragt, aber ich konnte dort nicht antworten. Prüfen Sie, ob Ihr Google-Drive-Konto mit vollem Zugriff verbunden ist, oder fragen Sie mich hier." },
} satisfies Record<Locale, Record<string, string>>;

/** Every reply Waka writes starts like this, in every language. It is how Waka tells its own replies from the person's. */
export const COMMENT_PREFIX = "Setall: ";

export async function driveAction(account: GoogleCommentSource["account"], action: string, input: Record<string, unknown>) {
  const { connectedAccountId, providerConfigId, remoteUserId } = account;
  try {
    return await appProject().execute({
      actionId: `${GOOGLE_COMMENTS_SERVICE}.${action}`, userId: remoteUserId, connectedAccountId: connectedAccountId!, providerConfigId: providerConfigId!, input,
    }, { timeoutMs: 20_000 });
  } catch (error) {
    if (error instanceof OomolConnectorError && ["credential_expired", "connected_account_not_found"].includes(error.errorCode)
      && await markConnectionExpired({ id: account.id, connectedAccountId: connectedAccountId! })) await notifyConnectorExpired(account.id);
    throw error;
  }
}

/** Comments show plain text only. */
export function plainReply(markdown: string) {
  return markdown
    .replace(/^[ \t]*```.*$/gm, "")
    .replace(/!?\[([^\]]*)\]\((\S+?)\)/g, (_, text: string, url: string) => !text || text === url ? url : `${text} (${url})`)
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^([ \t]*)[*+][ \t]+/gm, "$1- ")
    .replace(/\*\*(?=\S)([^\n]+?)\*\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n").trim();
}

/** The comment is read in Google, so a reply that points to web chat carries its address. */
export const withWebChat = (text: string, organizationId: string) => `${text}\n${consoleUrl("/chat", organizationId)}`;

export function shortReply(answer: string, { locale, organizationId }: Pick<GoogleCommentSource, "locale" | "organizationId">) {
  const text = plainReply(answer), more = withWebChat(commentCopy[emailLocale(locale)].more, organizationId);
  if (text.length <= MAX_REPLY) return { text, whole: true };
  return { text: text.slice(0, MAX_REPLY - more.length).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + more, whole: false };
}

export function writeCommentReply(source: GoogleCommentSource, job: Pick<GoogleCommentJob, "fileId" | "commentId" | "replyId">, text: string) {
  return driveAction(source.account, "replies.update", { fileId: job.fileId, commentId: job.commentId, replyId: job.replyId, content: COMMENT_PREFIX + text, fields: "id" });
}

/** Posts a reviewed answer as it was shown. False when the switch or the account is gone. */
export async function postCommentAnswer(job: GoogleCommentJob, text: string) {
  const source = await googleCommentSource(job.sourceId);
  if (!source) return false;
  await writeCommentReply(source, job, text);
  return true;
}

