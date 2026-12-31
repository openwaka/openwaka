"use client";

import { type ComponentProps, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronRight, Download, Folder } from "lucide-react";
import { cn } from "cn";

import { EmptyState } from "@/components/empty-state";
import { PageHeader, PageLoadError } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { WorkspaceListing } from "@/lib/api/workspace-files";
import { dayText, momentText } from "@/lib/dates";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { LoadError, loadErrorText, useOrgResource } from "@/lib/org-data";

const ROOT = "workspace";
/** The two folders at the top, by the name that Waka writes in chat. */
const FOLDERS: Record<string, { label: TranslationKey; about: TranslationKey }> = {
  inbox: { label: "filesReceived", about: "filesReceivedAbout" },
  outputs: { label: "filesMade", about: "filesMadeAbout" },
};

const FOCUS = "rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid";

export function FilesView() {
  const { orgId } = useWorkbenchOrg();
  return orgId ? <FilesDirectory key={orgId} orgId={orgId} /> : null;
}

/** The page is the same for every folder, so the address changes at once, without a trip to the server. */
function openFolder(href: string) {
  window.history.pushState(null, "", href);
  window.scrollTo(0, 0);
}

function FolderLink({ href, ...props }: ComponentProps<typeof Link> & { href: string }) {
  return <Link href={href} prefetch={false} onNavigate={(event) => { event.preventDefault(); openFolder(href); }} {...props} />;
}

/** The open space and folder are in the address, so that Back goes up, a reload stays and a teammate can be sent the link. */
function FilesDirectory({ orgId }: { orgId: string }) {
  const { t } = useLocale();
  const pathname = usePathname();
  const params = useSearchParams();
  const space = params.get("space") === "personal" ? "personal" : "team";
  const folder = params.get("path") ?? "";
  const href = (nextSpace: string, nextFolder: string) => {
    const query = new URLSearchParams({ ...(nextSpace === "personal" && { space: nextSpace }), ...(nextFolder && { path: nextFolder }) }).toString();
    return pathname + (query && "?" + query);
  };
  return (
    <div className="w-full space-y-6">
      <PageHeader title={t("navFiles")} description={t("filesIntro")} />
      <Tabs value={space} onValueChange={(value) => openFolder(href(String(value), ""))} className="gap-4">
        <TabsList aria-label={t("navFiles")}>
          <TabsTrigger value="team">{t("filesTeam")}</TabsTrigger>
          <TabsTrigger value="personal">{t("filesPersonal")}</TabsTrigger>
        </TabsList>
        <TabsContent value={space}>
          <FolderListing key={space + folder} orgId={orgId} space={space} folder={folder} href={(next) => href(space, next)} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function FolderListing({ orgId, space, folder, href }: { orgId: string; space: "team" | "personal"; folder: string; href: (folder: string) => string }) {
  const { t } = useLocale();
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const path = folder ? `${ROOT}/${folder}` : ROOT;
  const endpoint = `/api/orgs/${encodeURIComponent(orgId)}/workspace-files`;
  const url = `${endpoint}?${new URLSearchParams({ space, path, ...(cursor && { cursor }) })}`;
  const { data, error, reload } = useOrgResource<WorkspaceListing>({ key: url, load: async () => {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new LoadError(response.status, String((await response.json().catch(() => null))?.error ?? "request_failed"));
    return response.json();
  } });
  const parts = folder ? folder.split("/") : [];
  return (
    <div className="space-y-4">
      {parts.length ? (
        <nav aria-label={t("filesFolders")}>
          <ol className="flex flex-wrap items-center gap-x-1 gap-y-1 text-sm">
            {[space === "team" ? t("filesTeam") : t("filesPersonal"), ...parts].map((part, index) => {
              const last = index === parts.length, name = index === 1 && FOLDERS[part] ? t(FOLDERS[part].label) : part;
              return (
                <li key={index} className="flex min-w-0 items-center gap-1">
                  {index > 0 ? <ChevronRight aria-hidden strokeWidth={1.7} className="size-4 shrink-0 text-muted-foreground" /> : null}
                  {last ? <span aria-current="page" className="font-medium break-all">{name}</span>
                    : <FolderLink href={href(parts.slice(0, index).join("/"))} className={cn("break-all text-muted-foreground hover:text-foreground hover:underline", FOCUS)}>{name}</FolderLink>}
                </li>
              );
            })}
          </ol>
        </nav>
      ) : null}
      {error ? error instanceof LoadError && error.status === 404 ? <PageLoadError message={t("filesLoadError")} onRetry={reload} /> : <PageLoadError error={loadErrorText(error)} onRetry={reload} />
        : !data ? <FolderSkeleton rows={folder ? 4 : 2} />
        : !data.available ? <EmptyState title={t("filesNoStorageTitle")} description={t("filesNoStorage")} />
        : <>
          {!folder ? <TopFolders href={href} />
            : data.entries.length ? <FolderTable orgId={orgId} space={space} path={path} entries={data.entries} endpoint={endpoint} href={(name) => href(`${folder}/${name}`)} />
            : data.next ? <p className="text-sm text-muted-foreground">{t("filesNoneOnPage")}</p>
            : <EmptyState title={t("filesEmptyTitle")} description={t(parts[0] === "inbox" ? "filesReceivedAbout" : "filesEmpty")} />}
          {data.next || cursors.length ? (
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p role="status" className="text-2sm text-muted-foreground">{data.next ? t("filesMore") : t("filesEnd")}</p>
              <div className="flex gap-2">
                <Button variant="outline" disabled={!cursors.length} focusableWhenDisabled onClick={() => setCursors(cursors.slice(0, -1))}>{t("filesPrevious")}</Button>
                <Button variant="outline" disabled={!data.next} focusableWhenDisabled onClick={() => { if (data.next) setCursors([...cursors, data.next]); }}>{t("filesNext")}</Button>
              </div>
            </div>
          ) : null}
        </>}
    </div>
  );
}

const PANEL = "overflow-hidden rounded-xl border border-border bg-card";

/** The two folders at the top say what is in them. The grey name is the one Waka writes in chat. */
function TopFolders({ href }: { href: (folder: string) => string }) {
  const { t } = useLocale();
  return (
    <ul className={cn(PANEL, "divide-y divide-divider-subtle")}>
      {Object.entries(FOLDERS).map(([name, { label, about }]) => (
        <li key={name}>
          <FolderLink href={href(name)} aria-label={t(label)} className="flex min-h-[72px] cursor-default items-center gap-3 px-4 py-3 transition-colors hover:bg-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid">
            <Folder aria-hidden strokeWidth={1.7} className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">{t(label)} <span className="font-mono text-xs font-normal text-muted-foreground">{name}</span></span>
              <span className="mt-0.5 block text-2sm text-muted-foreground">{t(about)}</span>
            </span>
            <ChevronRight aria-hidden strokeWidth={1.7} className="size-4 shrink-0 text-subtle-foreground" />
          </FolderLink>
        </li>
      ))}
    </ul>
  );
}

function FolderTable({ orgId, space, path, entries, endpoint, href }: { orgId: string; space: string; path: string; entries: WorkspaceListing["entries"]; endpoint: string; href: (name: string) => string }) {
  const { locale, t } = useLocale();
  const timeZone = useMemberTimeZone();
  const size = (bytes: number) => {
    const [value, unit] = bytes < 1024 ? [bytes, "B"] : bytes < 1048576 ? [bytes / 1024, "KB"] : [bytes / 1048576, "MB"];
    return `${value.toLocaleString(locale, { maximumFractionDigits: 1 })} ${unit}`;
  };
  return (
    <div className={PANEL}>
      <table className="w-full table-fixed text-2sm">
        <thead className="border-b border-border text-left text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-3 font-medium">{t("filesName")}</th>
            <th scope="col" className="w-20 px-2 py-3 text-right font-medium">{t("filesSize")}</th>
            <th scope="col" className="w-24 py-3 pr-4 pl-2 text-right font-medium sm:w-40">{t("filesUpdated")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-divider-subtle">
          {entries.map((entry) => (
            // The link covers its row, so the whole row can be pressed.
            <tr key={entry.kind + (entry.path ?? entry.name)} className="relative transition-colors hover:bg-row-hover">
              <td className="px-4 py-3">
                {entry.kind === "directory" ? (
                  <FolderLink href={href(entry.name)} className="flex cursor-default items-center gap-2 text-sm after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid">
                    <Folder aria-hidden strokeWidth={1.7} className="size-4 shrink-0 text-muted-foreground" />
                    <span className="break-all">{entry.name}</span>
                  </FolderLink>
                ) : (
                  <a href={`${endpoint}/download?${new URLSearchParams({ space, path: `${path}/${entry.path ?? entry.name}` })}`} download title={t("filesDescription")}
                    onClick={() => trackProductEvent("waka_result_action", { org_id: orgId, action: "download", object_kind: "file", surface: "files", evidence: "requested" })}
                    className="flex cursor-default items-center gap-2 text-sm after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring focus-visible:after:outline-solid">
                    <Download aria-hidden strokeWidth={1.7} className="size-4 shrink-0 text-muted-foreground" />
                    <span className="break-all">{entry.name}</span>
                  </a>
                )}
              </td>
              <td className="px-2 py-3 text-right text-muted-foreground tabular-nums">{entry.size === null ? null : size(entry.size)}</td>
              <td className="py-3 pr-4 pl-2 text-right text-muted-foreground tabular-nums">
                {entry.updatedAt ? <time dateTime={entry.updatedAt} title={momentText(entry.updatedAt, locale, { timeZone })}>{dayText(entry.updatedAt, locale, { timeZone })}</time> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FolderSkeleton({ rows }: { rows: number }) {
  const { t } = useLocale();
  return (
    <div role="status" aria-busy="true" className={cn(PANEL, "divide-y divide-divider-subtle")}>
      <span className="sr-only">{t("filesLoading")}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden className={cn("flex items-center gap-3 px-4", rows === 2 ? "h-[72px]" : "h-11")}>
          <Skeleton className="size-5 shrink-0" />
          <Skeleton className="h-3.5 w-40" />
        </div>
      ))}
    </div>
  );
}
