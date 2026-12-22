import type { DocKind, DocVisibility } from "@waka/db";
import type { Locale } from "@/lib/locale";

export class DocsRequestError extends Error {
  constructor(readonly status: number, code: string, readonly body?: unknown) { super(code); }
}
export async function docsRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store", headers: { "content-type": "application/json", ...init?.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new DocsRequestError(response.status, body.error ?? "doc_unavailable", body);
  return body as T;
}
export function docsErrorText(error: unknown, locale: Locale, operation: "read" | "write" = "write") {
  const zh = locale === "zh";
  const pt = locale === "pt-BR";
  const de = locale === "de";
  if (error instanceof DocsRequestError) {
    if (error.message === "data_owner_required") return zh ? "页面包含同事个人账号的实时数据，只有该同事能让更多人看到。" : pt ? "Esta página mostra dados ao vivo da conta pessoal de um colega. Só essa pessoa pode mostrá-los a mais gente." : de ? "Diese Seite zeigt Live-Daten aus dem persönlichen Konto eines Teammitglieds. Nur diese Person kann sie weiteren Personen zeigen." : "This page shows live data from a teammate's personal account. Only that teammate can show it to more people.";
    if (error.status === 409) return zh ? "文档已有新版本。请关闭弹窗，查看最新版本后再恢复。" : pt ? "Já existe uma versão mais recente. Feche esta janela e confira a versão mais recente antes de restaurar." : de ? "Es gibt eine neuere Version. Schließen Sie diesen Dialog und prüfen Sie die neueste Version, bevor Sie wiederherstellen." : "A newer version exists. Close this dialog and view the latest version before restoring.";
    if ([401, 403, 404].includes(error.status)) return zh ? "文档不存在或权限已变更，请确认登录账号及团队。" : pt ? "O documento está indisponível ou o acesso mudou. Verifique sua conta e equipe." : de ? "Das Dokument ist nicht verfügbar oder der Zugriff hat sich geändert. Prüfen Sie Ihr Konto und Ihr Team." : "The doc is unavailable or access changed. Check your account and team.";
    if (error.status === 400) return zh ? "内容不符合要求，请检查后重试。" : pt ? "Verifique os dados informados e tente novamente." : de ? "Prüfen Sie die eingegebenen Werte und versuchen Sie es erneut." : "Check the entered values and try again.";
    if (error.status === 410) return zh ? "此版本文件暂时不可用，请重试或选择其他版本。" : pt ? "O arquivo desta versão está indisponível. Tente novamente ou escolha outra versão." : de ? "Die Datei dieser Version ist nicht verfügbar. Versuchen Sie es erneut oder wählen Sie eine andere Version." : "This version's file is unavailable. Retry or choose another version.";
    return zh ? "服务暂时不可用，请稍后重试。" : pt ? "Serviço indisponível. Tente novamente." : de ? "Der Dienst ist nicht verfügbar. Bitte versuchen Sie es erneut." : "Service unavailable. Please retry.";
  }
  if (operation === "read") return zh ? "无法检查文档更新，请检查连接后重试。" : pt ? "Não foi possível verificar atualizações do documento. Confira sua conexão e tente novamente." : de ? "Updates für das Dokument konnten nicht geprüft werden. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut." : "Could not check for document updates. Check your connection and retry.";
  return zh ? "网络连接失败，操作结果未确认。请检查连接后重试。" : pt ? "Falha na conexão; o resultado não foi confirmado. Confira sua conexão e tente novamente." : de ? "Die Verbindung ist fehlgeschlagen, das Ergebnis ist nicht bestätigt. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut." : "Connection failed; the result is unconfirmed. Check your connection and retry.";
}
export type DocRow = { id: string; title: string; kind: DocKind; createdByUserId: string | null; creatorName: string | null; visibility: DocVisibility; createdAt: string; canManage: boolean; version: { number: number; createdAt: string } | null };
