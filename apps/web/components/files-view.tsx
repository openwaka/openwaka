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
  const label = space === "team" ? t("filesTeam") : t("filesPersonal");
  const parts = path.split("/");
  return <div className="mx-auto w-full max-w-6xl space-y-8 px-4 py-8 sm:px-8 lg:px-10">
    <PageHeader title={t("navFiles")} description={t("filesDescription")} />
    <Tabs value={space} onValueChange={value => { setSpace(String(value)); enter("workspace"); }}>
      <TabsList variant="line" aria-label={t("navFiles")}>
        <TabsTrigger value="team">{t("filesTeam")}</TabsTrigger>
        <TabsTrigger value="personal">{t("filesPersonal")}</TabsTrigger>
      </TabsList>
      <TabsContent value={space} className="space-y-4 pt-4">
        <nav aria-label={t("filesFolders")}>
          <ol className="flex flex-wrap items-center gap-2 text-sm">
            {parts.map((part, index) => <li key={index} className="flex min-w-0 items-center gap-2">
              {index > 0 && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
              <button type="button" className="break-all text-left hover:underline focus-visible:outline-ring" aria-current={index === parts.length - 1 ? "page" : undefined} onClick={() => enter(parts.slice(0, index + 1).join("/"))}>{index === 0 ? label : part}</button>
            </li>)}
          </ol>
        </nav>
        {error ? <PageLoadError message={t("filesLoadError")} onRetry={reload} />
          : !data ? <p role="status" className="text-sm text-muted-foreground">{t("filesLoading")}</p>
          : !data.available ? <p className="text-sm text-muted-foreground">{t("filesNoStorage")}</p>
          : <>
            {path === "workspace" && <p className="text-sm text-muted-foreground">{t("filesIntro")}</p>}
            {data.entries.length > 0 ? <div className="overflow-hidden rounded-lg border bg-card">
              <table className="w-full table-fixed text-2sm">
                <thead className="border-b text-left text-muted-foreground"><tr>
                  <th className="px-4 py-3 font-medium">{t("filesName")}</th>
                  <th className="w-16 px-2 py-3 text-right font-medium sm:w-20">{t("filesSize")}</th>
                  <th className="w-24 px-2 py-3 text-right font-medium sm:w-40 sm:px-4">{t("filesUpdated")}</th>
                </tr></thead>
                <tbody className="divide-y divide-divider-subtle">{data.entries.map(entry => <tr key={entry.kind + (entry.path ?? entry.name)} className="hover:bg-row-hover">
                  <td className="px-4 py-3">
                    {entry.kind === "directory" ? <button type="button" className="flex w-full items-center gap-2 text-left hover:underline focus-visible:outline-ring" onClick={() => enter(path + "/" + entry.name)}><Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="break-all">{entry.name}</span></button>
                      : <a className="flex items-center gap-2 hover:underline focus-visible:outline-ring" href={`${endpoint}/download?${new URLSearchParams({ space, path: path + "/" + (entry.path ?? entry.name) })}`} download onClick={() => trackProductEvent("waka_result_action", { org_id: orgId, action: "download", object_kind: "file", surface: "files", evidence: "requested" })}><Download className="size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="break-all">{entry.name}</span></a>}
                  </td>
                  <td className="px-2 py-3 text-right tabular-nums text-muted-foreground">{entry.size === null ? "—" : entry.size < 1024 ? `${entry.size} B` : entry.size < 1048576 ? `${(entry.size / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} KB` : `${(entry.size / 1048576).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`}</td>
                  <td className="px-2 py-3 text-right tabular-nums text-muted-foreground sm:px-4">{entry.updatedAt ? <time dateTime={entry.updatedAt} title={new Date(entry.updatedAt).toLocaleString(locale)}>{new Date(entry.updatedAt).toLocaleDateString(locale)}</time> : "—"}</td>
                </tr>)}</tbody>
              </table>
            </div> : <p className="text-sm text-muted-foreground">{data.next ? t("filesNoneOnPage") : t("filesEmpty")}</p>}
            {(data.next || cursors.length > 0) && <div className="flex flex-wrap items-center justify-between gap-4">
              <p role="status" className="text-sm text-muted-foreground">{data.next ? t("filesMore") : t("filesEnd")}</p>
              <div className="flex gap-2"><Button variant="outline" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>{t("filesPrevious")}</Button><Button variant="outline" disabled={!data.next} onClick={() => { if (data.next) setCursors([...cursors, data.next]); }}>{t("filesNext")}</Button></div>
            </div>}
          </>}
      </TabsContent>
    </Tabs>
  </div>;
}
