"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Download, File as FileIcon, Info, Loader2, Lock, MoreHorizontal, Pencil, Power, PowerOff, Trash2 } from "lucide-react";
import { cn } from "cn";
import { toast } from "sonner";

import { Breadcrumb } from "@/components/page-header";
import { SkillAccounts } from "@/components/skill-accounts";
import { SkillPlaybookBanner } from "@/components/skill-playbook-banner";
import { CodeViewer, MarkdownArticle } from "@/components/skill-viewers";
import { useSkillsWorkspace, useUnsavedGuard } from "@/components/skills-workspace";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SkillSourceDialog } from "@/components/skill-source-dialog";
import { TeamSkillOverview } from "@/components/team-skill-overview";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { deleteSkill, fetchOrgSkillFile, orgSkillExportUrl, orgSkillFileUrl, saveSkillFile, setSkillEnabled } from "@/lib/api/real-client";
import type { SkillDetail } from "@/lib/api/skill-types";
import { errorCopyKey } from "@/lib/error-copy";
import { skillErrorText } from "@/lib/skill-error-text";
import { skillTitle } from "@/lib/skill-showcase";
import { useLocale } from "@/lib/i18n";
import { useInvalidateSkills } from "@/lib/org-data";
import { formatBytes, isMarkdownPath, readsLabel, SKILL_FILE, skillFolderPath } from "@/lib/skills-model";
import { useCopy } from "@/lib/use-copy";
import { skillHref } from "@/lib/use-skills";

export type FileContent =
  | { status: "text"; text: string; etag: string | null }
  | { status: "binary" }
  | { status: "error"; error: string };

type Edit = { baseText: string; etag: string | null; draft: string };

/**
 * One file of a skill in the reader: the top bar (breadcrumb, info popover, export, edit), the file as a document, as code or as a
 * download, and, for an admin, the editor in place of the file. Remounts for every file, which closes the info popover.
 */
export function SkillFile({ skill, file, shadowing }: { skill: SkillDetail; file: { path: string; size: number }; shadowing?: boolean }) {
  const { t, locale } = useLocale();
  const { orgId, pluginPreview } = useWorkbenchOrg();
  const { isAdmin, confirmLeave, skillOverview } = useSkillsWorkspace();
  const invalidateSkills = useInvalidateSkills();
  const overview = skillOverview && file.path === SKILL_FILE;
  const [source, setSource] = React.useState<{ path: string; edit: boolean } | null>(null);
  const path = source?.path ?? file.path;
  const isSkillFile = path === SKILL_FILE;
  const [edit, setEdit] = React.useState<Edit | null>(null);

  // ---- the file's content, read again whenever the skill changed (a save, or a change made in chat) ----
  const [content, setContent] = React.useState<FileContent | null>(null);
  React.useEffect(() => {
    if (!orgId || (overview && !source)) return;
    const controller = new AbortController();
    void fetchOrgSkillFile(orgId, skill.name, path, controller.signal).then((res) => {
      if (controller.signal.aborted) return;
      if (res.error) setContent({ status: "error", error: res.error });
      else if (res.text === null) setContent({ status: "binary" });
      else {
        const text = res.text;
        setContent({ status: "text", text, etag: res.etag });
        // A background refresh must never replace an open draft or its original version.
        if (source?.edit && isAdmin) setEdit(current => current ?? { baseText: text, etag: res.etag, draft: text });
      }
    });
    return () => controller.abort();
  }, [orgId, skill.name, path, skill.updatedAt, overview, source, isAdmin]);

  // ---- copying ----
  const { copied, copy } = useCopy();

  // ---- editing ----
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const dirty = edit !== null && edit.draft !== edit.baseText;
  const closeEditor = React.useCallback(() => {
    setEdit(null);
    setError(null);
    setConflict(false);
  }, []);
  useUnsavedGuard(dirty, closeEditor);

  function startEdit() {
    if (!isAdmin || content?.status !== "text") return;
    setEdit({ baseText: content.text, etag: content.etag, draft: content.text });
    setInfo(false);
  }

  function changeDraft(draft: string) {
    if (!edit || saving) return;
    setError(null);
    setEdit({ ...edit, draft });
  }

  function changeSource(next: typeof source) {
    if (saving) return;
    confirmLeave(() => {
      closeEditor();
      setContent(null);
      setSource(next);
    });
  }

  async function save() {
    if (!edit || !orgId || !isAdmin || !dirty || saving) return;
    setSaving(true);
    setError(null);
    const res = await saveSkillFile(orgId, skill.name, path, edit.draft, edit.etag ?? "");
    if (res.status === 200) {
      const etag = typeof res.body.etag === "string" ? res.body.etag : null;
      setContent({ status: "text", text: edit.draft, etag });
      await invalidateSkills(orgId, skill.name);
      setSaving(false);
      closeEditor();
      setSource(null);
      return;
    }
    setSaving(false);
    const code = typeof res.body.error === "string" ? res.body.error : `HTTP ${res.status}`;
    if (code === "conflict") setConflict(true);
    else if (code === "invalid_skill_file") {
      const reason = typeof res.body.reason === "string" ? res.body.reason : null;
      setError(reason ? t("skillsSaveInvalid", { reason: skillErrorText(reason, locale) }) : t("skillsErrorInvalidFile"));
    } else setError(t(errorCopyKey(code)));
  }

  /** Drops the draft and edits the latest file instead, after the person agreed to lose the draft. */
  function reload() {
    if (!orgId) return;
    confirmLeave(() => {
      void fetchOrgSkillFile(orgId, skill.name, path).then((res) => {
        if (res.error) setContent({ status: "error", error: res.error });
        else if (res.text === null) setContent({ status: "binary" });
        else {
          setContent({ status: "text", text: res.text, etag: res.etag });
          setEdit({ baseText: res.text, etag: res.etag, draft: res.text });
        }
      });
    });
  }

  // ---- the info popover: closes with Escape (focus goes back to its button), a click outside or the button ----
  const [info, setInfo] = React.useState(false);
  const infoButton = React.useRef<HTMLButtonElement>(null);
  const infoPopover = React.useRef<HTMLDivElement>(null);
  const showInfo = info && !edit;
  React.useEffect(() => {
    if (!showInfo) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (infoPopover.current?.contains(target) || infoButton.current?.contains(target))) return;
      setInfo(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setInfo(false);
      infoButton.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showInfo]);

  // ---- turning the skill off or on, and deleting it (admins) ----
  const router = useRouter();
  const [busy, setBusy] = React.useState<"toggle" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);

  async function toggle(enabled: boolean, undo = true) {
    if (!orgId || busy) return;
    setBusy("toggle");
    const res = await setSkillEnabled(orgId, skill.name, enabled);
    if (res.status === 200) await invalidateSkills(orgId, skill.name);
    setBusy(null);
    if (res.status !== 200) {
      toast.error(t(errorCopyKey(typeof res.body.error === "string" ? res.body.error : `HTTP ${res.status}`)));
      return;
    }
    const message = t(enabled ? "skillsTurnedOn" : "skillsTurnedOff", { name: skill.name });
    if (undo) toast.success(message, { action: { label: t("skillsUndo"), onClick: () => void toggle(!enabled, false) } });
    else toast.success(message);
  }

  async function remove() {
    if (!orgId || busy) return;
    setBusy("delete");
    const res = await deleteSkill(orgId, skill.name);
    if (res.status !== 200) {
      setBusy(null);
      toast.error(t(errorCopyKey(typeof res.body.error === "string" ? res.body.error : `HTTP ${res.status}`)));
      return;
    }
    router.push("/skills");
    await invalidateSkills(orgId);
    toast.success(t("skillsDeleted", { name: skill.name }));
  }

  const exportHref = orgId ? orgSkillExportUrl(orgId, skill.name) : undefined;

  const deleteDialog = (
    <AlertDialog open={confirmDelete} onOpenChange={(open) => (busy === "delete" ? undefined : setConfirmDelete(open))}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("skillsDeleteTitle", { name: skill.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("skillsDeleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy === "delete"}>{t("cancel")}</AlertDialogCancel>
          <Button variant="destructive" disabled={busy === "delete"} onClick={() => void remove()}>
            {busy === "delete" ? <Loader2 className="animate-spin" /> : null}
            {t("skillsDelete")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (overview) {
    return (
      <>
        <TeamSkillOverview skill={skill} shadowing={shadowing} exportHref={exportHref}
          busy={busy !== null} openSource={(edit) => changeSource({ path: SKILL_FILE, edit })}
          toggle={() => void toggle(!skill.enabled)} confirmDelete={() => setConfirmDelete(true)} />
        {source && (
          <SkillSourceDialog
            skill={skill} path={path} exportHref={exportHref} content={content}
            draft={edit?.draft} dirty={dirty} saving={saving} error={error} conflict={conflict}
            onClose={() => changeSource(null)}
            onSelect={(filePath) => changeSource({ path: filePath, edit: !!edit || source.edit })}
            onEdit={startEdit} onChange={changeDraft}
            onSave={() => void save()}
            onKeep={() => setConflict(false)}
            onReload={() => {
              setConflict(false);
              changeSource({ path, edit: true });
            }}
          />
        )}
        {deleteDialog}
      </>
    );
  }

  return (
    <div className="flex min-h-[calc(100svh-3rem)] min-w-0 flex-col bg-card md:min-h-svh">
      <div className="sticky top-12 z-10 flex min-h-[60px] flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-card px-4 py-2 md:top-0 md:pr-5 md:pl-8">
        <Breadcrumb items={[{ href: "/skills", label: t("skillsRoot") }, { href: skillHref(skill.name), label: skillTitle(skill.name, "team", locale) }]} current={path} />
        {edit ? (
          <div className="ml-auto flex flex-none items-center gap-2">
            <Button variant="ghost" disabled={saving} className="text-foreground/80" onClick={() => confirmLeave(closeEditor)}>
              {t("cancel")}
            </Button>
            <Button disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              {saving ? t("skillsSaving") : t("skillsSave")}
            </Button>
          </div>
        ) : (
          <div className="relative ml-auto flex flex-none items-center gap-1">
            {!isAdmin ? (
              <span className="mr-2 flex items-center gap-1.5 text-2sm text-muted-foreground">
                <Lock className="size-3.5" aria-hidden />
                {t("skillsReadOnly")}
              </span>
            ) : null}
            <Button
              ref={infoButton}
              variant="ghost"
              size="icon"
              aria-label={t("skillsInfoBtn")}
              aria-expanded={info}
              className={cn("text-foreground/80 [&_svg:not([class*='size-'])]:size-[18px]", info && "bg-accent")}
              onClick={() => setInfo((open) => !open)}
            >
              <Info />
            </Button>
            {exportHref ? (
              <a href={exportHref} download={`${skill.name}.zip`} className={cn(buttonVariants({ variant: "ghost" }), "gap-2 px-3 text-foreground/80")}>
                <Download className="size-4" />
                {t("skillsDownloadZip")}
              </a>
            ) : null}
            {isAdmin && content?.status !== "binary" ? (
              <Button variant="outline" disabled={content?.status !== "text"} className="ml-1" onClick={startEdit}>
                <Pencil className="size-[15px]" />
                {t("skillsEdit")}
              </Button>
            ) : null}
            {isAdmin ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="ghost" size="icon" aria-label={t("skillsMoreActions")} className="text-foreground/80 [&_svg:not([class*='size-'])]:size-[18px]" />}
                >
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="min-w-44">
                  <DropdownMenuItem disabled={busy !== null} onClick={() => void toggle(!skill.enabled)}>
                    {skill.enabled ? <PowerOff /> : <Power />}
                    {t(skill.enabled ? "skillsTurnOff" : "skillsTurnOn")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" disabled={busy !== null} onClick={() => setConfirmDelete(true)}>
                    <Trash2 />
                    {t("skillsDelete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {showInfo ? (
              <InfoPopover
                ref={infoPopover}
                name={skill.name}
                fileCount={skill.files.length}
                reads={isAdmin && skill.reads ? readsLabel(skill.reads, locale) : undefined}
                copyPath={() => void copy(skillFolderPath(skill.name), "path")}
                copiedPath={copied === "path"}
              />
            ) : null}
          </div>
        )}
      </div>

      {!skill.enabled ? (
        <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-muted px-4 py-2 text-2sm text-foreground/80 md:pr-5 md:pl-8">
          <PowerOff className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1">{t("skillsOffNotice")}</p>
          {isAdmin ? (
            <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void toggle(true)}>
              {t("skillsTurnOn")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {shadowing ? <p className="border-b border-border bg-sidebar px-4 py-3 text-sm md:px-8">{t("skillsShadowed")}</p> : null}
      {edit ? (
        <Editor
          path={path}
          draft={edit.draft}
          saving={saving}
          error={error}
          conflict={conflict}
          onChange={changeDraft}
          onSave={() => void save()}
          onCopyDraft={() => void copy(edit.draft, "draft")}
          copiedDraft={copied === "draft"}
          onReload={reload}
        />
      ) : isSkillFile && !pluginPreview ? (
        <>
          <SkillPlaybookBanner
            name={skill.name}
            description={skill.description}
            source="team"
            enabled={skill.enabled}
            files={skill.files.map((entry) => entry.path)}
          />
          {skill.ignoredFields?.length ? <p className="mx-auto w-full max-w-[844px] px-4 pt-3 md:px-8">{t("skillsIgnoredFields", { fields: skill.ignoredFields.join(", ") })}</p> : null}
          {skill.connectors?.length ? <SkillAccounts providers={skill.connectors} /> : null}
          <MarkdownArticle lead={skill.description} source={skill.instructions} />
        </>
      ) : !content ? (
        <div aria-busy="true" className="space-y-2 px-4 py-6 md:px-8">
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : content.status === "error" ? (
        <p role="alert" className="px-4 py-5 text-2sm text-destructive md:px-8">
          {t(errorCopyKey(content.error))}
        </p>
      ) : content.status === "binary" ? (
        <div className="flex flex-col items-center gap-2 px-6 py-20 text-center">
          <FileIcon className="mb-3 size-9 text-muted-foreground" aria-hidden />
          <h2 className="text-lg font-semibold break-all text-foreground">{path.split("/").pop()}</h2>
          <p className="mb-4 text-xs text-muted-foreground">{formatBytes(file.size)}</p>
          {orgId ? (
            <a href={orgSkillFileUrl(orgId, skill.name, path, true)} download={path.split("/").pop()} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <Download />
              {t("skillsFileDownload")}
            </a>
          ) : null}
        </div>
      ) : !isSkillFile && isMarkdownPath(path) ? (
        <MarkdownArticle source={content.text} />
      ) : (
        <CodeViewer path={path} text={content.text} />
      )}

      {deleteDialog}
    </div>
  );
}

function Editor({
  path,
  draft,
  saving,
  error,
  conflict,
  onChange,
  onSave,
  onCopyDraft,
  copiedDraft,
  onReload,
}: {
  path: string;
  draft: string;
  saving: boolean;
  error: string | null;
  conflict: boolean;
  onChange: (draft: string) => void;
  onSave: () => void;
  onCopyDraft: () => void;
  copiedDraft: boolean;
  onReload: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {path === SKILL_FILE ? (
        <p id="skill-editor-help" className="border-b border-border bg-background px-4 py-3 text-2sm leading-normal text-foreground/80 md:px-8">
          {t("skillsEditHelp")}
        </p>
      ) : null}
      <div id="skill-editor-error" role="alert">
        {conflict ? (
          <div className="space-y-3 border-b border-border bg-destructive/5 px-4 py-3 text-2sm leading-6 text-destructive md:px-8">
            <p>{t("skillsConflict")}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="xs" onClick={onCopyDraft}>
                {copiedDraft ? <Check /> : <Copy />}
                {copiedDraft ? t("skillsCopied") : t("skillsConflictCopy")}
              </Button>
              <Button variant="outline" size="xs" onClick={onReload}>
                {t("skillsConflictReload")}
              </Button>
            </div>
          </div>
        ) : error ? (
          <p className="border-b border-border bg-destructive/5 px-4 py-3 text-2sm leading-6 break-words text-destructive md:px-8">{error}</p>
        ) : null}
      </div>
      <label htmlFor="skill-editor" className="sr-only">
        {path}
      </label>
      <textarea
        id="skill-editor"
        autoFocus
        spellCheck={false}
        value={draft}
        readOnly={saving}
        aria-describedby="skill-editor-help skill-editor-error"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            onSave();
          }
        }}
        className="min-h-80 w-full flex-1 resize-none rounded-none border-0 bg-card px-4 pt-6 pb-12 font-mono text-2sm leading-[1.75] text-foreground [tab-size:2] outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring md:px-8"
      />
    </div>
  );
}

/** "About this skill": reads, files, path (with a copy control) and who sees it, in a popover under the info button. */
function InfoPopover({
  ref,
  name,
  fileCount,
  reads,
  copyPath,
  copiedPath,
}: {
  ref: React.Ref<HTMLDivElement>;
  name: string;
  fileCount: number;
  reads?: string;
  copyPath: () => void;
  copiedPath: boolean;
}) {
  const { t } = useLocale();
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t("skillsInfoBtn")}
      className="absolute top-[calc(100%+8px)] right-0 z-20 w-[380px] max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-5 text-popover-foreground shadow-overlay"
    >
      <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm leading-normal">
        {reads ? (
          <>
            <dt className="text-muted-foreground">{t("skillsInfoReads")}</dt>
            <dd data-testid="skill-reads">{reads}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">{t("skillsInfoFiles")}</dt>
        <dd className="tabular-nums">{fileCount}</dd>
        <dt className="text-muted-foreground">{t("skillsInfoPath")}</dt>
        <dd>
          <p className="font-mono text-2sm leading-[21px] [overflow-wrap:anywhere]">{skillFolderPath(name)}</p>
          <button
            type="button"
            onClick={copyPath}
            className="mt-2 inline-flex items-center gap-1.5 text-2sm text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {copiedPath ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
            {copiedPath ? t("skillsCopied") : t("skillsCopyPath")}
          </button>
        </dd>
        <dt className="text-muted-foreground">{t("skillsInfoScope")}</dt>
        <dd>{t("skillsInfoScopeAll")}</dd>
      </dl>
    </div>
  );
}
