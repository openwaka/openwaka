"use client";

import type { DocKind, DocVisibility as Visibility } from "@waka/db";
import { TeammatePicker } from "@/components/connector-access";
import { trackProductEvent } from "@/lib/analytics/product-client";

import { useEffect, useState } from "react";
import { Check, Copy, Globe, Loader2, Lock, Users } from "lucide-react";
import { cn } from "cn";

import { DocDomains } from "@/components/doc-domains";
import { DocDataReviewPanel, docDataReview, type DocDataReview } from "@/components/doc-live-data";
import { hasSignIn, useDocsText } from "@/components/docs-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { docsErrorText, docsRequest, DocsRequestError } from "@/lib/docs-client";
import { docUrl } from "@/lib/docs-origin";

type Grant = { memberId: string };
export function DocShareDialog({
  doc,
  publicOrigin,
  customDomains,
  siteCustomDomains = false,
  open,
  onOpenChange,
  onSaved,
}: {
  doc: { id: string; title: string; kind: DocKind; organizationId: string; visibility: Visibility; createdByUserId?: string | null; sharedMembers?: Grant[]; siteUrl?: string | null; version?: { number: number; sourceFormat?: string } | null };
  publicOrigin: string | null;
  customDomains: boolean;
  siteCustomDomains?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (visibility: Visibility, members: Grant[]) => void;
}) {
  const { locale, tr } = useDocsText();
  const site = doc.kind === "site", signIn = hasSignIn(doc);
  const [visibility, setVisibility] = useState(doc.visibility);
  const [choice, setChoice] = useState(doc.visibility);
  const [saved, setSaved] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [primaryOrigin, setPrimaryOrigin] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const linkFor = (shown: Visibility) => signIn ? siteUrl : primaryOrigin && docUrl(doc.id, { visibility: shown, primaryOrigin, publicOrigin });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [review, setReview] = useState<DocDataReview | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);

  // What the dialog said belongs to one visit. Saving changes the doc, which must not take "Copied" away again.
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- A new visit starts without the last one's answers.
    setNotice("");
    setCopied(false);
    setConfirmRevoke(false);
    setReview(null);
    setError("");
  }, [open, doc.id]);

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The choice starts from what is saved, and again after a save.
    setLoadFailed(false);
    setVisibility(doc.visibility);
    setChoice(doc.visibility);
    setPrimaryOrigin(location.origin);
    let cancelled = false;
    function load(found: { sharedMembers?: Grant[]; siteUrl?: string | null }) {
      if (cancelled) return;
      const ids = (found.sharedMembers ?? []).map(m => m.memberId);
      setSaved(ids);
      setSelected(ids);
      setSiteUrl(found.siteUrl ?? "");
    }
    // The Docs list has neither the selected teammates nor a site's own address.
    if ((doc.visibility !== "specific" && !signIn) || doc.sharedMembers) load({ sharedMembers: doc.sharedMembers, siteUrl: doc.siteUrl });
    else {
      setSaved(null);
      void docsRequest<Parameters<typeof load>[0]>(`/api/docs/${doc.id}`).then(load)
        .catch(() => { if (!cancelled) setLoadFailed(true); });
    }
    return () => { cancelled = true; };
  }, [open, doc.id, doc.visibility, doc.sharedMembers, doc.siteUrl, signIn]);

  /** Whether it is saved: a change that shows less, or live data, first asks. */
  async function save(next: Visibility) {
    if (busy || !saved) return false;
    if (visibility === "public" && next !== "public" && !confirmRevoke) {
      setConfirmRevoke(true);
      return false;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await docsRequest<{ visibility: Visibility }>(`/api/orgs/${doc.organizationId}/docs/${doc.id}`, {
        method: "PATCH",
        body: JSON.stringify({ visibility: next, confirmPublic: next === "public", sharedMemberIds: next === "specific" ? selected : undefined, confirmData: review?.confirm }),
      });
      setVisibility(result.visibility);
      setConfirmRevoke(false);
      setReview(null);
      setCopied(false);
      const ids = result.visibility === "specific" ? selected : [];
      setSaved(ids);
      setSelected(ids);
      setNotice(tr("Sharing saved.", "分享设置已保存。", "Compartilhamento salvo.", "Freigabe gespeichert."));
      onSaved(result.visibility, ids.map(memberId => ({ memberId })));
      return true;
    } catch (failure) {
      const needed = docDataReview(failure);
      setReview(needed);
      if (needed) {
        trackProductEvent("waka_doc_data_review_shown", { surface: "share_dialog", org_id: doc.organizationId });
        return false;
      }
      setError(failure instanceof DocsRequestError && failure.message === "data_owner_required" ? docsErrorText(failure, locale) : tr("Could not update sharing. Your change was not confirmed; please retry.", "分享设置未确认保存成功，请重试。", "Não foi possível confirmar a alteração do compartilhamento. Tente novamente.", "Das Teilen konnte nicht aktualisiert werden. Ihre Änderung wurde nicht bestätigt. Bitte versuchen Sie es erneut."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const shared = visibility === "public";
  const changed = choice !== visibility || (choice === "specific" && saved !== null &&
    (selected.length !== saved.length || selected.some(id => !saved.includes(id))));

  /** Copies the link of what is chosen. A choice that is not saved yet is saved first, or the link would open nothing for them. */
  async function copy() {
    if (changed && !(await save(choice))) return;
    setError("");
    try {
      await navigator.clipboard.writeText(linkFor(choice));
      trackProductEvent("waka_result_action", { action: "copy_link", object_kind: "doc", surface: "share_dialog", evidence: "clipboard", outcome: "success", org_id: doc.organizationId });
      setCopied(true);
    } catch {
      setCopied(false);
      trackProductEvent("waka_result_action", { action: "copy_link", object_kind: "doc", surface: "share_dialog", evidence: "clipboard", outcome: "failure", org_id: doc.organizationId });
      setError(tr("Could not copy. Select the link and copy it manually.", "复制失败，请选中下方链接手动复制。", "Não foi possível copiar. Selecione o link e copie manualmente.", "Kopieren fehlgeschlagen. Markieren Sie den Link und kopieren Sie ihn manuell."));
    }
  }

  const options = [
    { value: "specific", Icon: Lock, label: tr("Specific people", "仅指定人", "Pessoas específicas", "Bestimmte Personen"),
      hint: site ? tr("Only the creator, team admins, and selected teammates can open this site.", "仅创建者、团队管理员和选中的成员可打开站点。", "Só quem criou, administradores e membros selecionados podem abrir o site.", "Nur Ersteller, Admins und ausgewählte Teammitglieder können diese Website öffnen.")
        : tr("Only the creator, team admins, and selected teammates can open this doc.", "仅创建者、团队管理员和选中的成员可打开文档。", "Só quem criou, administradores e membros selecionados podem abrir o documento.", "Nur Ersteller, Admins und ausgewählte Teammitglieder können dieses Dokument öffnen.") },
    { value: "team", Icon: Users, label: tr("Team members", "团队成员", "Membros da equipe", "Teammitglieder"),
      hint: site ? tr("Any signed-in member of this team can open this site.", "本团队的所有成员登录后均可打开。", "Qualquer membro conectado desta equipe pode abrir o site.", "Alle angemeldeten Teammitglieder können diese Website öffnen.")
        : tr("Any signed-in member of this team can open this doc.", "本团队的所有成员登录后均可打开。", "Qualquer membro conectado desta equipe pode abrir o documento.", "Alle angemeldeten Teammitglieder können dieses Dokument öffnen.") },
    { value: "public", Icon: Globe, label: tr("Public link", "公开链接", "Link público", "Öffentlicher Link"),
      hint: site ? tr("Anyone with the link can read and download, including live data and future versions.", "任何持有链接的人都可阅读和下载，包括实时数据和之后发布的版本。", "Qualquer pessoa com o link pode ler e baixar, inclusive dados ao vivo e versões futuras.", "Alle mit dem Link können die Website mit Live-Daten und künftigen Versionen lesen und herunterladen.")
        : tr("Anyone with the link can read and download, including future versions.", "任何持有链接的人都可阅读和下载，包括之后发布的版本。", "Qualquer pessoa com o link pode ler e baixar, inclusive versões futuras.", "Alle mit dem Link können das Dokument und künftige Versionen lesen und herunterladen.") },
  ] as const;
  const linkId = `share-link-${doc.id}`;
  const saving = tr("Saving…", "正在保存…", "Salvando…", "Speichern …");

  return (
    <Dialog open={open} onOpenChange={(value) => (busy ? undefined : onOpenChange(value))}>
      <DialogContent className="max-h-[92dvh] gap-4 overflow-y-auto sm:max-w-[520px]">
        <DialogHeader className="pr-8">
          <DialogTitle>{site ? tr("Share site", "分享站点", "Compartilhar site", "Website teilen") : tr("Share doc", "分享文档", "Compartilhar documento", "Dokument teilen")}</DialogTitle>
          <DialogDescription className="break-words">{doc.title}</DialogDescription>
        </DialogHeader>

        <fieldset disabled={busy} className="min-w-0 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {options.filter(({ value }) => !signIn || value !== "public").map(({ value, Icon, label, hint }) => {
            const active = choice === value;
            return (
              <div key={value} className={cn("transition-colors", active && "bg-primary/[0.025]")}>
                <label className="relative flex cursor-pointer items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/40 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring">
                  <span
                    aria-hidden
                    className={cn(
                      "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                      active ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                    )}
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{label}</span>
                    <span className="mt-0.5 block text-2sm leading-5 text-muted-foreground">{hint}</span>
                  </span>
                  <input
                    type="radio"
                    name="doc-access"
                    className="absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
                    aria-label={label}
                    checked={active}
                    onChange={() => {
                      setChoice(value);
                      setConfirmRevoke(false);
                      setReview(null);
                      setNotice("");
                      setError("");
                      setCopied(false);
                    }}
                  />
                  <span
                    aria-hidden
                    className={cn(
                      "mt-1 flex size-[18px] shrink-0 items-center justify-center rounded-full border transition-colors",
                      active ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background",
                    )}
                  >
                    {active ? <span className="size-1.5 rounded-full bg-current" /> : null}
                  </span>
                </label>
                {value === "specific" && active && saved && (
                  <div className="px-4 pb-3.5">
                    <TeammatePicker organizationId={doc.organizationId} docCreatorId={doc.createdByUserId ?? null}
                      saved={saved} selected={selected} disabled={busy} onChange={ids => { setSelected(ids); setNotice(""); setConfirmRevoke(false); setReview(null); }} />
                  </div>
                )}
              </div>
            );
          })}
        </fieldset>
        {signIn && <p className="text-2sm text-muted-foreground">
          {tr("Teammates sign in with their Waka email. To add a client, ask Waka in chat.", "成员用自己的 Waka 邮箱登录。要添加客户，请在聊天中告诉 Waka。", "Os colegas entram com o e-mail que usam na Waka. Para adicionar um cliente, peça à Waka no chat.", "Teammitglieder melden sich mit ihrer Waka-E-Mail-Adresse an. Um Kunden hinzuzufügen, bitten Sie Waka im Chat.")}
        </p>}
        {confirmRevoke && <p role="alert" className="rounded-lg bg-warning-bg p-3 text-2sm text-warning">
          {tr("Disable public access? Downloaded copies cannot be recalled.", "确认关闭公开访问？已下载的副本无法撤回。", "Desativar o acesso público? Não é possível recuperar cópias baixadas.", "Öffentlichen Zugriff deaktivieren? Heruntergeladene Kopien lassen sich nicht zurückrufen.")}
        </p>}
        {review && <DocDataReviewPanel review={review} />}

        {notice ? (
          <p role="status" className="flex items-start gap-2 text-2sm text-success">
            <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
            {notice}
          </p>
        ) : null}

        <div className="space-y-2">
          <label htmlFor={linkId} className="text-2sm font-medium text-foreground">
            {signIn ? tr("Site address", "站点地址", "Endereço do site", "Website-Adresse") : choice === "specific" ? tr("Restricted link", "受限链接", "Link restrito", "Eingeschränkter Link") : choice === "public" ? tr("Public link", "公开链接", "Link público", "Öffentlicher Link") : tr("Team link", "团队链接", "Link da equipe", "Team-Link")}
          </label>
          <div className="flex items-center gap-2">
            <Input
              id={linkId}
              readOnly
              // The address of a public link is given once it works.
              value={choice === "public" && !shared ? "" : linkFor(choice)}
              placeholder={tr("Works once public sharing is on", "开启公开分享后生效", "Funciona após ativar o link público", "Gilt, sobald das öffentliche Teilen aktiv ist")}
              onFocus={(event) => event.target.select()}
              className="min-w-0 flex-1 bg-muted/40 font-mono text-xs text-muted-foreground"
            />
            <Button variant="outline" className="shrink-0" disabled={!linkFor(choice) || busy || (changed && !saved)} focusableWhenDisabled onClick={() => void copy()}>
              {copied ? <Check /> : <Copy />}
              {copied ? tr("Copied", "已复制", "Copiado", "Kopiert") : !changed ? tr("Copy link", "复制链接", "Copiar link", "Link kopieren")
                : choice === "public" ? tr("Enable and copy", "开启并复制", "Ativar e copiar", "Aktivieren und kopieren") : tr("Save and copy", "保存并复制", "Salvar e copiar", "Speichern und kopieren")}
            </Button>
          </div>
          {copied ? (
            <p role="status" className="text-xs text-success">
              {tr("Link copied to clipboard.", "链接已复制到剪贴板。", "Link copiado para a área de transferência.", "Link in die Zwischenablage kopiert.")}
            </p>
          ) : null}
        </div>

        {open && (signIn ? siteCustomDomains : customDomains) &&
          <DocDomains key={doc.id + (signIn ? "site" : visibility)} organizationId={doc.organizationId} docId={doc.id} active={signIn || (shared && choice === "public")} isSite={signIn} />}

        {loadFailed && <p role="alert" className="text-2sm text-destructive">{tr("Could not load access. Reopen to retry.", "无法加载权限，请重新打开。", "Reabra para tentar carregar o acesso.", "Zugriff konnte nicht geladen werden. Bitte erneut öffnen.")}</p>}
        {error ? (
          <p role="alert" className="text-2sm text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button key={changed ? "cancel" : "done"} variant={changed ? "outline" : "default"} disabled={busy} onClick={() => confirmRevoke ? setConfirmRevoke(false) : onOpenChange(false)}>
            {changed ? tr("Cancel", "取消", "Cancelar", "Abbrechen") : tr("Done", "完成", "Concluir", "Fertig")}
          </Button>
          {changed && <Button key={confirmRevoke ? "confirm-disable" : "save"} variant={confirmRevoke ? "destructive" : "default"} disabled={busy || !saved} onClick={() => void save(choice)}>
            {busy && <Loader2 className="animate-spin" />}
            {busy ? saving : review ? tr("Share live data", "分享实时数据", "Compartilhar dados ao vivo", "Live-Daten teilen") : choice === "public" ? tr("Enable public sharing", "开启公开分享", "Ativar compartilhamento público", "Öffentliches Teilen aktivieren")
              : confirmRevoke ? tr("Confirm disable", "确认关闭", "Confirmar desativação", "Deaktivieren bestätigen")
              : shared ? tr("Disable public sharing", "关闭公开分享", "Desativar compartilhamento público", "Öffentliches Teilen deaktivieren")
              : tr("Save", "保存", "Salvar", "Speichern")}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
