"use client";

import { useState } from "react";
import { ChevronRight, Download, Folder } from "lucide-react";

import { PageHeader, PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { WorkspaceListing } from "@/lib/api/workspace-files";
import { useLocale } from "@/lib/i18n";
import { useOrgResource } from "@/lib/org-data";

export function FilesView() {
  const { orgId } = useWorkbenchOrg();
  return orgId ? <FilesDirectory key={orgId} orgId={orgId} /> : null;
}

function FilesDirectory({ orgId }: { orgId: string }) {
  const { locale, t } = useLocale();
  const tr = (en: string, zh: string, pt: string, de: string) => locale === "zh" ? zh : locale === "pt-BR" ? pt : locale === "de" ? de : en;
  const [space, setSpace] = useState("team");
  const [path, setPath] = useState("workspace");
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const query = new URLSearchParams({ space, path, ...(cursor && { cursor }) });
  const endpoint = `/api/orgs/${encodeURIComponent(orgId)}/workspace-files`;
  const url = `${endpoint}?${query}`;
  const { data, error, reload } = useOrgResource<WorkspaceListing>({ key: url, load: async () => {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("files_unavailable");
    return response.json();
  } });
  const enter = (next: string) => { setPath(next); setCursors([]); };
  const label = space === "team" ? tr("Team files", "团队文件", "Arquivos da equipe", "Teamdateien") : tr("Only you", "仅你可见", "Só você", "Nur Sie");
  const parts = path.split("/");
  return <div className="mx-auto w-full max-w-6xl space-y-8 px-4 py-8 sm:px-8 lg:px-10">
    <PageHeader title={t("navFiles")} description={tr("Open a file to download it.", "点击文件即可下载。", "Abra um arquivo para baixá-lo.", "Öffnen Sie eine Datei, um sie herunterzuladen.")} />
    <Tabs value={space} onValueChange={value => { setSpace(String(value)); enter("workspace"); }}>
      <TabsList variant="line" aria-label={t("navFiles")}>
        <TabsTrigger value="team">{tr("Team files", "团队文件", "Arquivos da equipe", "Teamdateien")}</TabsTrigger>
        <TabsTrigger value="personal">{tr("Only you", "仅你可见", "Só você", "Nur Sie")}</TabsTrigger>
      </TabsList>
      <TabsContent value={space} className="space-y-4 pt-4">
        <nav aria-label={tr("Folders", "文件夹导航", "Pastas", "Ordner")}>
          <ol className="flex flex-wrap items-center gap-2 text-sm">
            {parts.map((part, index) => <li key={index} className="flex min-w-0 items-center gap-2">
              {index > 0 && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
              <button type="button" className="break-all text-left hover:underline focus-visible:outline-ring" aria-current={index === parts.length - 1 ? "page" : undefined} onClick={() => enter(parts.slice(0, index + 1).join("/"))}>{index === 0 ? label : part}</button>
            </li>)}
          </ol>
        </nav>
        {error ? <PageLoadError message={tr("Files are unavailable. Check your team and access, then retry.", "无法读取文件。请确认团队和访问权限后重试。", "Arquivos indisponíveis. Confira sua equipe e seu acesso e tente novamente.", "Dateien sind nicht verfügbar. Prüfen Sie Ihr Team und Ihren Zugriff und versuchen Sie es erneut.")} onRetry={reload} />
          : !data ? <p role="status" className="text-sm text-muted-foreground">{tr("Loading files…", "正在读取文件…", "Carregando arquivos…", "Dateien werden geladen…")}</p>
          : !data.available ? <p className="text-sm text-muted-foreground">{tr("This installation has no workspace storage. Ask your deployment admin to enable it, then ask Waka to save a file.", "此安装尚未配置文件存储。请联系部署管理员启用，再请 Waka 保存文件。", "Esta instalação não tem armazenamento de arquivos. Peça ao administrador para ativá-lo e depois peça ao Waka para salvar um arquivo.", "Diese Installation hat keinen Dateispeicher. Bitten Sie die Administration, ihn einzurichten, und anschließend Waka, eine Datei zu speichern.")}</p>
          : <>
            {path === "workspace" && <p className="text-sm text-muted-foreground">{tr("Saved attachments and finished files. Ask Waka to save a file here. Drafts and internal files are not listed.", "这里显示已保存的附件和成品文件。可以请 Waka 保存文件。草稿和内部文件不在此列出。", "Anexos salvos e arquivos prontos. Peça ao Waka para salvar um arquivo aqui. Rascunhos e arquivos internos não aparecem.", "Gespeicherte Anhänge und fertige Dateien. Bitten Sie Waka, hier eine Datei zu speichern. Entwürfe und interne Dateien werden nicht angezeigt.")}</p>}
            {data.entries.length > 0 ? <div className="overflow-hidden rounded-lg border bg-card">
              <table className="w-full table-fixed text-2sm">
                <thead className="border-b text-left text-muted-foreground"><tr>
                  <th className="px-4 py-3 font-medium">{tr("Name", "名称", "Nome", "Name")}</th>
                  <th className="w-16 px-2 py-3 text-right font-medium sm:w-20">{tr("Size", "大小", "Tamanho", "Größe")}</th>
                  <th className="w-24 px-2 py-3 text-right font-medium sm:w-40 sm:px-4">{tr("Last change", "最后修改", "Alterado", "Geändert")}</th>
                </tr></thead>
                <tbody className="divide-y divide-divider-subtle">{data.entries.map(entry => <tr key={entry.kind + entry.name} className="hover:bg-row-hover">
                  <td className="px-4 py-3">
                    {entry.kind === "directory" ? <button type="button" className="flex w-full items-center gap-2 text-left hover:underline focus-visible:outline-ring" onClick={() => enter(path + "/" + entry.name)}><Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="break-all">{entry.name}</span></button>
                      : <a className="flex items-center gap-2 hover:underline focus-visible:outline-ring" href={`${endpoint}/download?${new URLSearchParams({ space, path: path + "/" + entry.name })}`} download onClick={() => trackProductEvent("waka_result_action", { org_id: orgId, action: "download", object_kind: "file", surface: "files", evidence: "requested" })}><Download className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="break-all">{entry.name}</span></a>}
                  </td>
                  <td className="px-2 py-3 text-right tabular-nums text-muted-foreground">{entry.size === null ? "—" : entry.size < 1024 ? `${entry.size} B` : entry.size < 1048576 ? `${(entry.size / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} KB` : `${(entry.size / 1048576).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`}</td>
                  <td className="px-2 py-3 text-right tabular-nums text-muted-foreground sm:px-4">{entry.updatedAt ? <time dateTime={entry.updatedAt} title={new Date(entry.updatedAt).toLocaleString(locale)}>{new Date(entry.updatedAt).toLocaleDateString(locale)}</time> : "—"}</td>
                </tr>)}</tbody>
              </table>
            </div> : <p className="text-sm text-muted-foreground">{data.next ? tr("No visible files in this part. Continue to the next page.", "此部分没有可显示的文件，请继续下一页。", "Nenhum arquivo visível nesta parte. Continue na próxima página.", "In diesem Teil sind keine Dateien sichtbar. Gehen Sie zur nächsten Seite.") : tr("No files here. Ask Waka to save one in this space.", "这里还没有文件。请 Waka 在此空间保存一个文件。", "Ainda não há arquivos aqui. Peça ao Waka para salvar um neste espaço.", "Hier sind noch keine Dateien. Bitten Sie Waka, eine in diesem Bereich zu speichern.")}</p>}
            {(data.next || cursors.length > 0) && <div className="flex flex-wrap items-center justify-between gap-4">
              <p role="status" className="text-sm text-muted-foreground">{data.next ? tr("This is part of the folder. More entries are on the next page.", "当前仅显示文件夹的一部分，下一页还有内容。", "Esta é parte da pasta. Há mais itens na próxima página.", "Dies ist ein Teil des Ordners. Weitere Einträge stehen auf der nächsten Seite.") : tr("End of folder.", "已到文件夹末尾。", "Fim da pasta.", "Ende des Ordners.")}</p>
              <div className="flex gap-2"><Button variant="outline" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>{tr("Previous", "上一页", "Anterior", "Zurück")}</Button><Button variant="outline" disabled={!data.next} onClick={() => { if (data.next) setCursors([...cursors, data.next]); }}>{tr("Next", "下一页", "Próxima", "Weiter")}</Button></div>
            </div>}
          </>}
      </TabsContent>
    </Tabs>
  </div>;
}
