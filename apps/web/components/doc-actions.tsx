"use client";

import type { DocKind, DocVisibility } from "@waka/db";

import { useEffect, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";

import { DocDataReviewPanel, docDataReview, type DocDataReview } from "@/components/doc-live-data";
import { hasSignIn, useDocsText } from "@/components/docs-ui";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { docsErrorText, docsRequest, DocsRequestError } from "@/lib/docs-client";

/** Same solid destructive confirm as removing a member. */
const DESTRUCTIVE_ACTION = "bg-destructive text-destructive-foreground [background-image:none] hover:bg-destructive/90";

/**
 * Copyable chat instruction with the permanent doc ID; editing stays in the owning team's chat. Mounted per opening,
 * like DocManageDialog, so copy feedback starts fresh each time.
 */
export function DocEditInstructionDialog({ id, title, signIn, onClose }: { id: string; title: string; signIn: boolean; onClose: () => void }) {
  const { locale, tr } = useDocsText();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  const label = tr("Edit with Setall", "让 Setall 修改", "Editar com a Setall", "Mit Setall bearbeiten");
  const value = signIn
    ? tr(`Change the site “${title}” (docId: ${id}). Keep the data people entered. My requested changes: `, `请修改站点「${title}」（docId: ${id}），保留已录入的数据。我的修改要求：`, `Altere o site “${title}” (docId: ${id}). Mantenha os dados inseridos. Minhas alterações: `, `Ändern Sie die Website „${title}“ (docId: ${id}). Behalten Sie die eingegebenen Daten. Meine gewünschten Änderungen: `)
    : locale === "zh"
    ? `请修改文档「${title}」（docId: ${id}）。先读取最新版本到工作区，在本地修改文件，然后基于读取的版本发布。我的修改要求：`
    : locale === "pt-BR"
      ? `Edite “${title}” (docId: ${id}). Leia a versão mais recente no espaço de trabalho, edite o arquivo local e publique com base na versão lida. Minhas alterações: `
    : locale === "de"
      ? `Bearbeiten Sie „${title}“ (docId: ${id}). Lesen Sie die neueste Version in den Arbeitsbereich, bearbeiten Sie die lokale Datei und veröffentlichen Sie sie auf Grundlage der gelesenen Version. Meine gewünschten Änderungen: `
    : `Edit “${title}” (docId: ${id}). Read the latest version into the workspace, edit the local file, then publish based on the version read. My requested changes: `;

  async function copy() {
    setError(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
      setError(true);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader className="pr-8">
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {tr("Copy into this team's Setall chat and add your requested changes.", "复制到该团队的 Setall 聊天中，并补充修改要求。", "Copie para a conversa desta equipe com a Setall e acrescente as alterações desejadas.", "Kopieren Sie den Text in den Setall-Chat dieses Teams und ergänzen Sie Ihre gewünschten Änderungen.")}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label={tr("Edit instruction", "修改指令", "Instrução de edição", "Bearbeitungsanweisung")}
          readOnly
          rows={5}
          value={value}
          onFocus={(event) => event.target.select()}
          className="resize-none bg-muted/50 text-[13px] leading-relaxed"
        />
        {error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {tr("Copy failed. Select the text and copy manually.", "复制失败，请选中文本手动复制。", "Não foi possível copiar. Selecione o texto e copie manualmente.", "Kopieren fehlgeschlagen. Markieren Sie den Text und kopieren Sie ihn manuell.")}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => void copy()}>
            {copied ? <Check /> : <Copy />}
            {copied ? tr("Copied", "已复制", "Copiado", "Kopiert") : tr("Copy instruction", "复制指令", "Copiar instrução", "Anweisung kopieren")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Restoring a site with sign-in publishes its code again, which takes up to two minutes. */
function RestoreProgress() {
  const { tr } = useDocsText();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <p className="flex justify-between gap-3 text-[13px] text-muted-foreground">
      <span role="status">{tr("Publishing the code again…", "正在重新发布代码…", "Publicando o código novamente…", "Code wird erneut veröffentlicht …")}</span>
      <span aria-hidden className="tabular-nums">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</span>
    </p>
  );
}

/**
 * Rename (form dialog), restore and delete (confirmations, like removing a member). Mounted per action, so a
 * canceled rename starts from the saved title next time; failures keep the dialog and its input.
 */
export function DocManageDialog({
  doc,
  action,
  onClose,
  onSaved,
}: {
  doc: { id: string; title: string; kind: DocKind; organizationId: string; visibility?: DocVisibility; currentVersion?: number; version?: { number: number; sourceFormat?: string } | null };
  action: "rename" | "delete" | "restore";
  onClose: () => void;
  onSaved: () => void;
}) {
  const { locale, tr } = useDocsText();
  const [title, setTitle] = useState(doc.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<DocDataReview | null>(null);
  const version = doc.version?.number, site = doc.kind === "site", signIn = hasSignIn(doc);

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    const base = `/api/orgs/${doc.organizationId}/docs/${doc.id}`;
    try {
      if (action === "restore") {
        await docsRequest(`${base}/restore`, {
          method: "POST",
          body: JSON.stringify({ version, expectedVersion: doc.currentVersion, confirmRestore: true, confirmData: review?.confirm }),
        });
      } else {
        await docsRequest(base, {
          method: action === "delete" ? "DELETE" : "PATCH",
          ...(action === "rename" ? { body: JSON.stringify({ title: title.trim() }) } : {}),
        });
      }
      onSaved();
    } catch (failure) {
      const needed = docDataReview(failure);
      setReview(needed);
      if (needed) trackProductEvent("waka_doc_data_review_shown", { surface: "restore_dialog", org_id: doc.organizationId });
      // The work may still have finished after the answer was lost, so say what to check.
      else if (signIn && action !== "rename" && !(failure instanceof DocsRequestError && failure.status < 500)) setError(action === "restore"
        ? tr("Could not confirm the restore. Reload the page to see which version is live, then try again if needed.", "未能确认恢复结果。请刷新页面查看线上运行的版本，必要时再试一次。", "Não foi possível confirmar a restauração. Recarregue a página para ver qual versão está no ar e, se preciso, tente novamente.", "Die Wiederherstellung konnte nicht bestätigt werden. Laden Sie die Seite neu, prüfen Sie die aktive Version und versuchen Sie es bei Bedarf erneut.")
        : tr("Could not finish deleting the site. Please try again.", "站点未能完全删除，请重试。", "Não foi possível concluir a exclusão do site. Tente novamente.", "Die Website konnte nicht vollständig gelöscht werden. Bitte versuchen Sie es erneut."));
      else setError(docsErrorText(failure, locale));
    } finally {
      setBusy(false);
    }
  }

  const errorLine = error ? (
    <p role="alert" className="text-[13px] text-destructive">
      {error}
    </p>
  ) : null;

  if (action === "rename") {
    const inputId = `doc-title-${doc.id}`;
    return (
      <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader className="pr-8">
            <DialogTitle>{site ? tr("Rename site", "修改标题", "Renomear site", "Website umbenennen") : tr("Rename doc", "修改标题", "Renomear documento", "Dokument umbenennen")}</DialogTitle>
            <DialogDescription>
              {signIn
                ? tr(
                    "The link stays the same. The live site title updates the next time you publish.",
                    "修改标题不会改变链接。下次发布后，线上网站的标题才会跟着更新。",
                    "O link permanece o mesmo. O título do site no ar será atualizado na próxima publicação.",
                    "Der Link bleibt gleich. Der Titel der Live-Website ändert sich erst bei der nächsten Veröffentlichung.",
                  )
                : tr("The link stays the same.", "修改标题不会改变链接。", "O link permanece o mesmo.", "Der Link bleibt gleich.")}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (title.trim()) void save();
            }}
          >
            <div className="space-y-2">
              <label htmlFor={inputId} className="text-[13px] font-medium text-foreground">
                {tr("Title", "标题", "Título", "Titel")}
              </label>
              <Input
                id={inputId}
                autoFocus
                maxLength={200}
                value={title}
                aria-invalid={error ? true : undefined}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            {errorLine}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                {tr("Cancel", "取消", "Cancelar", "Abbrechen")}
              </Button>
              <Button type="submit" disabled={busy || !title.trim()}>
                {busy ? <Loader2 className="animate-spin" /> : null}
                {busy ? tr("Saving…", "正在保存…", "Salvando…", "Speichern …") : tr("Save", "保存", "Salvar", "Speichern")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  const restore = action === "restore";
  const publicNote = doc.visibility === "public";
  return (
    <AlertDialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {restore ? tr(`Restore v${version}?`, `恢复 v${version}？`, `Restaurar v${version}?`, `v${version} wiederherstellen?`) : tr(`Delete “${doc.title}”?`, `删除「${doc.title}」？`, `Excluir “${doc.title}”?`, `„${doc.title}“ löschen?`)}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {signIn
              ? restore
                ? tr(`Only the code goes back to v${version}, as a new version. The data people entered stays. This takes up to two minutes.`, `只有代码会恢复到 v${version}，并发布为新版本。已录入的数据会保留。最多需要两分钟。`, `Só o código volta para a v${version}, como uma nova versão. Os dados inseridos são mantidos. Isso leva até dois minutos.`, `Nur der Code wird auf v${version} zurückgesetzt, als neue Version. Die eingegebenen Daten bleiben erhalten. Das dauert bis zu zwei Minuten.`)
                : tr("The site and all data people entered in it are permanently deleted. The link stops working immediately. This cannot be undone.", "站点及其中录入的所有数据将永久删除。链接将立即失效，此操作无法撤销。", "O site e todos os dados inseridos nele serão excluídos permanentemente. O link deixará de funcionar imediatamente. Esta ação não pode ser desfeita.", "Die Website und alle darin eingegebenen Daten werden dauerhaft gelöscht. Der Link funktioniert sofort nicht mehr. Das lässt sich nicht rückgängig machen.")
              : restore
              ? tr(
                  `Restore v${version} as a new version. All history is kept.${publicNote ? " The restored content becomes public immediately." : ""}`,
                  `将 v${version} 恢复为新版本，保留全部历史。${publicNote ? "恢复的内容将立即公开。" : ""}`, `Restaurar v${version} como uma nova versão. Todo o histórico será mantido.${publicNote ? " O conteúdo restaurado se tornará público imediatamente." : ""}`,
                  `v${version} als neue Version wiederherstellen. Der gesamte Verlauf bleibt erhalten.${publicNote ? " Der wiederhergestellte Inhalt wird sofort öffentlich." : ""}`,
                )
              : tr("The link stops working immediately. All versions will be deleted. This cannot be undone.", "链接将立即失效，所有版本都会删除，此操作无法撤销。", "O link deixará de funcionar imediatamente. Todas as versões serão excluídas. Esta ação não pode ser desfeita.", "Der Link funktioniert sofort nicht mehr. Alle Versionen werden gelöscht. Das lässt sich nicht rückgängig machen.")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {review ? <DocDataReviewPanel review={review} /> : null}
        {signIn && restore && busy ? <RestoreProgress /> : null}
        {errorLine}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{tr("Cancel", "取消", "Cancelar", "Abbrechen")}</AlertDialogCancel>
          <AlertDialogAction disabled={busy} className={restore ? undefined : DESTRUCTIVE_ACTION} onClick={() => void save()}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {busy ? signIn && restore ? tr("Restoring…", "正在恢复…", "Restaurando…", "Wird wiederhergestellt …") : tr("Saving…", "正在保存…", "Salvando…", "Speichern …") : restore ? tr("Restore", "恢复", "Restaurar", "Wiederherstellen") : tr("Delete", "删除", "Excluir", "Löschen")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
