"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { useDocsText } from "@/components/docs-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { DocDomain } from "@/lib/doc-domain";
import { docsRequest, DocsRequestError } from "@/lib/docs-client";

function DnsField({ label, value }: { label: string; value: string }) {
  const { tr } = useDocsText();
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = tr("Copy", "复制", "Copiar", "Kopieren");
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <span className="text-xs text-muted-foreground">{label}</span>
        <code className="block select-all break-all text-xs">{value}</code>
        {copied === false && <p role="alert" className="text-xs text-destructive">
          {tr("Select and copy manually.", "请选中后手动复制。", "Selecione e copie manualmente.", "Bitte markieren und manuell kopieren.")}
        </p>}
      </div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={copy + " " + label} onClick={async () => {
        try { await navigator.clipboard.writeText(value); setCopied(true); } catch { setCopied(false); }
      }}>
        {copied ? <Check className="text-success" /> : <Copy />}
      </Button>
    </div>
  );
}

/** `active` is false while a Doc is not public. Its addresses can then only be removed. */
export function DocDomains({ organizationId, docId, active, isSite = false }: { organizationId: string; docId: string; active: boolean; isSite?: boolean }) {
  const { tr } = useDocsText();
  const endpoint = `/api/orgs/${organizationId}/docs/${docId}/domains`;
  const [items, setItems] = useState<DocDomain[]>();
  const [input, setInput] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const unavailable = tr("Could not load domains. Reopen Share to retry.", "域名加载失败，请重新打开分享窗口。", "Não foi possível carregar os domínios. Reabra Compartilhar.", "Domains konnten nicht geladen werden. Öffnen Sie den Freigabedialog erneut.");
  useEffect(() => {
    let mounted = true;
    void docsRequest<{ items: DocDomain[] }>(endpoint).then(result => {
      if (mounted) setItems(result.items);
    }).catch(() => { if (mounted) setError(unavailable); });
    return () => { mounted = false; };
  }, [endpoint, unavailable]);

  async function submit(action: "add" | "check" | "remove", hostname: string) {
    if (busy || !items || !hostname) return;
    setBusy(action === "add" ? "add" : hostname);
    setError("");
    trackProductEvent("waka_doc_domain_requested", { action, org_id: organizationId });
    try {
      const { domain } = await docsRequest<{ domain?: DocDomain }>(endpoint, {
        method: "POST", body: JSON.stringify({ action, hostname }),
      });
      if (action === "remove") setItems(items.filter(item => item.hostname !== hostname));
      else if (domain) {
        setItems([domain, ...items.filter(item => item.hostname !== domain.hostname)]);
        if (action === "add") setInput("");
      }
      setConfirm("");
    } catch (err) {
      const code = err instanceof DocsRequestError ? err.message : "";
      if (code === "expired") setItems(items.filter(item => item.hostname !== hostname));
      setError(code === "expired" ? tr("Verification expired. Add the domain again.", "验证已过期，请重新添加域名。", "A verificação expirou. Adicione o domínio novamente.", "Die Überprüfung ist abgelaufen. Fügen Sie die Domain erneut hinzu.")
        : code === "invalid_hostname" ? tr("Enter your own domain without a protocol, port or path.", "请输入你自己的域名，不含协议、端口或路径。", "Informe um domínio seu, sem protocolo, porta ou caminho.", "Geben Sie Ihre eigene Domain ohne Protokoll, Port oder Pfad ein.")
        : code === "domain_conflict" ? tr("This domain is unavailable.", "该域名暂不可用。", "Este domínio não está disponível.", "Diese Domain ist nicht verfügbar.")
        : code === "domain_limit" ? tr("Your team has reached its limit of 20 domains.", "团队已达到 20 个域名的上限。", "A equipe atingiu o limite de 20 domínios.", "Ihr Team hat das Limit von 20 Domains erreicht.")
        : tr("Could not confirm the change. Reopen Share to check.", "未能确认操作结果，请重新打开分享窗口查看。", "Não foi possível confirmar a alteração. Reabra Compartilhar para conferir.", "Die Änderung konnte nicht bestätigt werden. Öffnen Sie den Freigabedialog erneut."));
    } finally {
      setBusy("");
    }
  }

  const title = tr("Custom domain", "自定义域名", "Domínio personalizado", "Eigene Domain");
  const status = {
    pending: tr("Waiting for DNS", "等待 DNS 生效", "Aguardando DNS", "Warten auf DNS"),
    issuing: tr("Issuing certificate", "正在签发证书", "Emitindo certificado", "Zertifikat wird ausgestellt"),
    live: tr("Live", "已上线", "No ar", "Online"),
    paused: tr("Paused", "已暂停", "Pausado", "Pausiert"),
    failed: tr("Could not check", "检查失败", "Falha na verificação", "Prüfung fehlgeschlagen"),
  };
  const label = "text-2sm font-medium";
  if (!active && !items?.length && !error) return null;
  const remove = tr("Remove", "移除", "Remover", "Entfernen");
  return (
    <fieldset disabled={!!busy || !items} className="min-w-0 space-y-3 border-t pt-3">
      {active ? <form className="space-y-2" onSubmit={e => { e.preventDefault(); void submit("add", input.trim()); }}>
        <label htmlFor="doc-domain" className={label}>{title}</label>
        <div className="flex gap-2">
          <Input id="doc-domain" className="flex-1" autoCapitalize="none" spellCheck={false} autoComplete="off"
            value={input} onChange={e => setInput(e.target.value)} placeholder={isSite ? "portal.example.com" : "status.example.com"} />
          <Button type="submit" variant="outline" disabled={!input.trim()}>
            {busy === "add" && <Loader2 className="animate-spin" />}
            {tr("Add", "添加", "Adicionar", "Hinzufügen")}
          </Button>
        </div>
      </form> : <div className="space-y-1">
        <p className={label}>{title}</p>
        <p className="text-2sm text-muted-foreground">{tr("Opens only while this doc is public.", "只有文档公开时才能打开。", "Abre apenas enquanto o documento é público.", "Nur erreichbar, solange das Dokument öffentlich ist.")}</p>
      </div>}
      {error && <p role="alert" className="text-2sm text-destructive">{error}</p>}
      {items?.map(domain => (
        <div key={domain.hostname} className="space-y-3 rounded-xl border bg-card p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {domain.status === "live" ? <a href={`https://${domain.hostname}/`} target="_blank" rel="noreferrer" className="break-all font-medium underline">{domain.hostname}</a>
              : <span className="break-all font-medium">{domain.hostname}</span>}
            <Badge role="status" variant={domain.status === "live" ? "success" : domain.status === "pending" || domain.status === "failed" ? "warning" : "secondary"}>{status[domain.status]}</Badge>
          </div>
          {active && domain.status === "pending" && <>
            <p className="text-2sm text-muted-foreground">{tr("Add these DNS records and check again within 2 hours.", "请添加以下 DNS 记录，并在两小时内重新检查。", "Adicione estes registros DNS e verifique novamente em até 2 horas.", "Fügen Sie diese DNS-Einträge hinzu und prüfen Sie sie innerhalb von 2 Stunden erneut.")}</p>
            {domain.records.map(({ type, name, value }) => (
              <div key={name + value} className="space-y-1 rounded-lg bg-muted p-3">
                <DnsField label={type + " · " + tr("Name", "名称", "Nome", "Name")} value={name} />
                <DnsField label={type + " · " + tr("Value", "值", "Valor", "Wert")} value={value} />
              </div>
            ))}
          </>}
          {confirm === domain.hostname &&
            <p role="alert" className="text-2sm">{isSite
              ? tr("Disconnect this domain? The site’s own address will still work.", "确认移除此域名？站点自己的地址仍然有效。", "Desconectar este domínio? O endereço do site continuará funcionando.", "Domain entfernen? Die eigene Adresse der Website bleibt gültig.")
              : tr("Disconnect this domain? The doc’s own link will still work.", "确认移除此域名？文档自己的链接仍然有效。", "Desconectar este domínio? O link do documento continuará funcionando.", "Domain entfernen? Der Link des Dokuments bleibt gültig.")}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {busy === domain.hostname && <Loader2 className="size-4 animate-spin" />}
            {confirm === domain.hostname ? <>
              <Button variant="ghost" size="sm" onClick={() => setConfirm("")}>{tr("Cancel", "取消", "Cancelar", "Abbrechen")}</Button>
              <Button variant="destructive" size="sm" onClick={() => void submit("remove", domain.hostname)}>{remove}</Button>
            </> : <>
              <Button variant="ghost" size="sm" onClick={() => setConfirm(domain.hostname)}>{remove}</Button>
              {active && <Button variant="outline" size="sm" onClick={() => void submit("check", domain.hostname)}>{tr("Check again", "重新检查", "Verificar novamente", "Erneut prüfen")}</Button>}
            </>}
          </div>
        </div>
      ))}
    </fieldset>
  );
}
