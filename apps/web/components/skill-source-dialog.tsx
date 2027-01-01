"use client";

import * as React from "react";
import { Check, Copy, Download, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";

import type { FileContent } from "@/components/skill-file";
import { useSkillsWorkspace } from "@/components/skills-workspace";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SkillDetail } from "@/lib/api/skill-types";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { skillTitle } from "@/lib/skill-showcase";
import { SKILL_FILE } from "@/lib/skills-model";
import { useCopy } from "@/lib/use-copy";

type Props = {
  skill: SkillDetail;
  path: string;
  exportHref?: string;
  content: FileContent | null;
  draft?: string;
  dirty: boolean;
  saving: boolean;
  error: string | null;
  conflict: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  onEdit: () => void;
  onChange: (text: string) => void;
  onSave: () => void;
  onKeep: () => void;
  onReload: () => void;
};

/** In the preview, keep the published instructions behind the original file. */
export function SkillSourceDialog({
  skill, path, exportHref, content, draft, dirty, saving, error, conflict,
  onClose, onSelect, onEdit, onChange, onSave, onKeep, onReload,
}: Props) {
  const { t, locale } = useLocale();
  const { isAdmin } = useSkillsWorkspace();
  const { copied, copy } = useCopy();
  const editor = React.useRef<HTMLTextAreaElement>(null);
  const text = draft ?? (content?.status === "text" ? content.text : undefined);
  const editing = draft !== undefined;
  const isCopied = text !== undefined && copied === text;
  const help = editing && path === SKILL_FILE;

  async function copyText() {
    if (text !== undefined && !(await copy(text, text))) toast.error(t("skillsSourceCopyFailed"));
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent showCloseButton={!saving}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-y-auto p-4 sm:max-w-[760px] sm:p-6 sm:pb-0">
        <DialogHeader className="gap-1 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{t("skillsSourceTitle")}</DialogTitle>
            <Badge variant="secondary">{t(isAdmin ? "skillsSourceAdmin" : "skillsReadOnly")}</Badge>
          </div>
          <DialogDescription className="wrap-anywhere">{skillTitle(skill.name, "team", locale)}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 text-2sm text-muted-foreground max-sm:basis-full">
            {t("skillsSourceFile")}
            <select value={path} disabled={saving} onChange={event => onSelect(event.target.value)}
              className="h-9 min-w-0 flex-1 rounded-lg border bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:max-w-64">
              {skill.files.map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={text === undefined} onClick={() => void copyText()}>
              {isCopied ? <Check /> : <Copy />}{t(isCopied ? "skillsCopied" : "skillsCopy")}
            </Button>
            {exportHref && <a href={exportHref} download={skill.name + ".zip"} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <Download />{t("skillsDownloadZip")}
            </a>}
          </div>
        </div>
        {text !== undefined ? (
          <textarea
            key={path}
            ref={editor}
            id="skill-editor"
            spellCheck={false}
            aria-label={path}
            aria-describedby={help ? "skill-editor-help" : undefined}
            readOnly={!editing || saving}
            autoFocus={editing}
            value={text}
            onChange={event => onChange(event.target.value)}
            onKeyDown={event => {
              if (editing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                onSave();
              }
            }}
            className="h-[min(348px,42dvh)] min-h-32 w-full resize-none rounded-lg border bg-background p-3 font-mono text-2sm leading-6 [tab-size:2] outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        ) : !content ? (
          <div aria-busy="true" className="grid h-40 place-items-center"><Loader2 className="size-5 animate-spin" /></div>
        ) : content.status === "error" ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-destructive">
            {t(errorCopyKey(content.error))}
            <Button variant="outline" size="sm" onClick={() => onSelect(path)}>{t("retry")}</Button>
          </div>
        ) : <p>{t("skillsDraftFileNotText")}</p>}
        {help && <p id="skill-editor-help" className="text-2sm text-muted-foreground">{t("skillsEditHelp")}</p>}
        {error && <p role="alert" className="text-2sm text-destructive">{error}</p>}
        <div className="-mx-4 flex flex-wrap items-center justify-end gap-2 border-t px-4 pt-4 sm:-mx-6 sm:px-6 sm:pb-4">
          {dirty && <span className="mr-auto text-2sm text-muted-foreground">{t("settingUnsaved")}</span>}
          <Button variant="ghost" disabled={saving} onClick={onClose}>{t(editing ? "cancel" : "close")}</Button>
          {editing ? (
            <Button disabled={!dirty || saving} onClick={onSave}>
              {saving && <Loader2 className="animate-spin" />}{t(saving ? "skillsSaving" : "skillsSave")}
            </Button>
          ) : isAdmin && content?.status === "text" && (
            <Button onClick={() => { onEdit(); editor.current?.focus(); }}><Pencil />{t("skillsEdit")}</Button>
          )}
        </div>
        <AlertDialog open={conflict} onOpenChange={open => { if (!open) onKeep(); }}>
          <AlertDialogContent finalFocus={editor} className="w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[560px]">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("skillsConflictTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("skillsConflictHelp")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="flex-wrap">
              <AlertDialogCancel>{t("skillsKeepEditing")}</AlertDialogCancel>
              <Button variant="outline" onClick={() => void copyText()}>
                {isCopied ? <Check /> : <Copy />}{t(isCopied ? "skillsCopied" : "skillsConflictCopy")}
              </Button>
              <AlertDialogAction onClick={onReload}>{t("skillsConflictReload")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
