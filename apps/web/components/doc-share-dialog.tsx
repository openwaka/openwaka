"use client";

import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useState } from "react";
import { Check, Copy, Globe, Loader2, Lock } from "lucide-react";
import { cn } from "cn";

import { useDocsText } from "@/components/docs-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { docsRequest } from "@/lib/docs-client";
import { docUrl } from "@/lib/docs-origin";

type Visibility = "team" | "public";

/**
 * One access card (state, consequence, the single change available) above the link. The saved state stays
 * on screen after a change; revoking asks once more inline.
 */
export function DocShareDialog({
  doc,
  publicOrigin,
  open,
  onOpenChange,
  onSaved,
}: {
  doc: { id: string; title: string; organizationId: string; visibility: Visibility };
  publicOrigin: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (visibility: Visibility) => void;
}) {
  const { tr } = useDocsText();
  const [visibility, setVisibility] = useState(doc.visibility);
  const [primaryOrigin, setPrimaryOrigin] = useState("");
  const url = primaryOrigin && docUrl(doc.id, { visibility, primaryOrigin, publicOrigin });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the saved state on open, then let the dialog own edits.
    setVisibility(doc.visibility);
    setPrimaryOrigin(location.origin);
    setCopied(false);
    setConfirmRevoke(false);
    setNotice("");
    setError("");
    // The mounted dialog owns its successful mutation state until it is closed.
  }, [open, doc.id]);

  async function save(next: Visibility) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await docsRequest<{ visibility: Visibility }>(`/api/orgs/${doc.organizationId}/docs/${doc.id}`, {
        method: "PATCH",
        body: JSON.stringify({ visibility: next, confirmPublic: next === "public" }),
      });
      setVisibility(saved.visibility);
      setConfirmRevoke(false);
      setCopied(false);
      setNotice(
        saved.visibility === "public"
          ? tr("Public sharing is on. Copy the link below to share.", "已开启公开分享，可复制下方链接发送给他人。", "O compartilhamento público está ativado. Copie o link abaixo para compartilhar.", "Das öffentliche Teilen ist aktiv. Kopieren Sie den Link unten, um ihn weiterzugeben.")
          : tr("Public sharing is off. Only team members can open this link.", "已关闭公开分享，此链接现在仅团队成员可访问。", "O compartilhamento público está desativado. Somente membros da equipe podem abrir este link.", "Das öffentliche Teilen ist aus. Nur Teammitglieder können diesen Link öffnen."),
      );
      onSaved(saved.visibility);
    } catch {
      setError(tr("Could not update sharing. Your change was not confirmed; please retry.", "分享设置未确认保存成功，请重试。", "Não foi possível confirmar a alteração do compartilhamento. Tente novamente.", "Das Teilen konnte nicht aktualisiert werden. Ihre Änderung wurde nicht bestätigt. Bitte versuchen Sie es erneut."));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    setError("");
    try {
      await navigator.clipboard.writeText(url);
      trackProductEvent("waka_result_action", { action: "copy_link", object_kind: "doc", surface: "share_dialog", evidence: "clipboard", outcome: "success", org_id: doc.organizationId });
      setCopied(true);
    } catch {
      setCopied(false);
      trackProductEvent("waka_result_action", { action: "copy_link", object_kind: "doc", surface: "share_dialog", evidence: "clipboard", outcome: "failure", org_id: doc.organizationId });
      setError(tr("Could not copy. Select the link and copy it manually.", "复制失败，请选中下方链接手动复制。", "Não foi possível copiar. Selecione o link e copie manualmente.", "Kopieren fehlgeschlagen. Markieren Sie den Link und kopieren Sie ihn manuell."));
    }
  }

  const shared = visibility === "public";
  const linkId = `share-link-${doc.id}`;
  const saving = tr("Saving…", "正在保存…", "Salvando…", "Speichern …");

  return (
    <Dialog open={open} onOpenChange={(value) => (busy ? undefined : onOpenChange(value))}>
      <DialogContent className="gap-5 sm:max-w-[500px]">
        <DialogHeader className="pr-8">
          <DialogTitle>{tr("Share doc", "分享文档", "Compartilhar documento", "Dokument teilen")}</DialogTitle>
          <DialogDescription className="break-words">{doc.title}</DialogDescription>
        </DialogHeader>

        <section className="border border-border">
          <div className="flex items-start gap-3 p-4">
            <span
              aria-hidden
              className={cn("flex size-9 shrink-0 items-center justify-center", shared ? "bg-success/10 text-success" : "bg-muted text-muted-foreground")}
            >
              {shared ? <Globe className="size-4" /> : <Lock className="size-4" />}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {shared ? tr("Public link enabled", "已公开分享", "Link público ativado", "Öffentlicher Link aktiv") : tr("Team members only", "仅团队可见", "Somente membros da equipe", "Nur Teammitglieder")}
              </p>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {shared
                  ? tr("Anyone with the link can read and download, including future versions.", "任何持有链接的人都可阅读和下载，包括之后发布的版本。", "Qualquer pessoa com o link pode ler e baixar, inclusive versões futuras.", "Jede Person mit dem Link kann lesen und herunterladen, auch künftige Versionen.")
                  : tr("Sign in with a team account to read this doc.", "需要使用本团队账号登录后访问。", "Entre com uma conta da equipe para ler este documento.", "Melden Sie sich mit einem Team-Konto an, um dieses Dokument zu lesen.")}
              </p>
            </div>
          </div>
          {!shared ? (
            <div className="flex flex-col gap-3 border-t border-border bg-muted/40 px-4 py-3">
              <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
                {tr(
                  "Enabling public sharing lets anyone with the link read and download this doc, including future versions.",
                  "开启后，任何持有链接的人都可阅读和下载本文档，包括之后发布的新版本。", "Ativar o compartilhamento público permite que qualquer pessoa com o link leia e baixe este documento, inclusive versões futuras.",
                  "Wenn Sie das öffentliche Teilen aktivieren, kann jede Person mit dem Link dieses Dokument lesen und herunterladen, auch künftige Versionen.",
                )}
              </p>
              <Button size="sm" variant="outline" className="shrink-0 self-start" disabled={busy} onClick={() => void save("public")}>
                {busy ? <Loader2 className="animate-spin" /> : <Globe />}
                {busy ? saving : tr("Enable public sharing", "开启公开分享", "Ativar compartilhamento público", "Öffentliches Teilen aktivieren")}
              </Button>
            </div>
          ) : null}
          {shared && !confirmRevoke ? (
            <div className="flex justify-end border-t border-border bg-muted/40 px-4 py-2">
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive/5 hover:text-destructive"
                disabled={busy}
                onClick={() => setConfirmRevoke(true)}
              >
                {tr("Disable public sharing", "关闭公开分享", "Desativar compartilhamento público", "Öffentliches Teilen deaktivieren")}
              </Button>
            </div>
          ) : null}
          {shared && confirmRevoke ? (
            <div className="flex flex-col gap-3 border-t border-border bg-warning-bg px-4 py-3">
              <p role="alert" className="min-w-0 flex-1 text-[13px] text-warning">
                {tr(
                  "Disable public access? New anonymous requests will be blocked. Downloaded copies cannot be recalled.",
                  "确认关闭公开访问？新的匿名访问将被拒绝，已下载的副本无法撤回。", "Desativar o acesso público? Novos acessos anônimos serão bloqueados. Cópias já baixadas não podem ser recuperadas.",
                  "Öffentlichen Zugriff deaktivieren? Neue anonyme Zugriffe werden blockiert. Bereits heruntergeladene Kopien lassen sich nicht zurückrufen.",
                )}
              </p>
              <div className="flex shrink-0 gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmRevoke(false)}>
                  {tr("Cancel", "取消", "Cancelar", "Abbrechen")}
                </Button>
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => void save("team")}>
                  {busy ? <Loader2 className="animate-spin" /> : null}
                  {busy ? saving : tr("Confirm disable", "确认关闭", "Confirmar desativação", "Deaktivieren bestätigen")}
                </Button>
              </div>
            </div>
          ) : null}
        </section>

        {notice ? (
          <p role="status" className="flex items-start gap-2 text-[13px] text-success">
            <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
            {notice}
          </p>
        ) : null}

        <div className="space-y-2">
          <label htmlFor={linkId} className="text-[13px] font-medium text-foreground">
            {shared ? tr("Public link", "公开链接", "Link público", "Öffentlicher Link") : tr("Team link", "团队链接", "Link da equipe", "Team-Link")}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <Textarea
              id={linkId}
              readOnly
              rows={2}
              value={url}
              onFocus={(event) => event.target.select()}
              className="min-h-0 flex-1 resize-none bg-muted/50 font-mono text-[12px] leading-5 break-all"
            />
            <Button variant="outline" className="sm:w-[112px]" disabled={!url} onClick={() => void copy()}>
              {copied ? <Check /> : <Copy />}
              {copied ? tr("Copied", "已复制", "Copiado", "Kopiert") : tr("Copy link", "复制链接", "Copiar link", "Link kopieren")}
            </Button>
          </div>
          {copied ? (
            <p role="status" className="text-[12px] text-success">
              {tr("Link copied to clipboard.", "链接已复制到剪贴板。", "Link copiado para a área de transferência.", "Link in die Zwischenablage kopiert.")}
            </p>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button disabled={busy} onClick={() => onOpenChange(false)}>
            {tr("Done", "完成", "Concluir", "Fertig")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
