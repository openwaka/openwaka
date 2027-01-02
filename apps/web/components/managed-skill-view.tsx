"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Copy, Download, Power } from "lucide-react";
import { toast } from "sonner";
import useSWR from "swr";

import { ManagedSkillOverview } from "@/components/managed-skill-overview";
import { Breadcrumb, PageLoadError } from "@/components/page-header";
import { SkillAccounts } from "@/components/skill-accounts";
import { SkillPlaybookBanner } from "@/components/skill-playbook-banner";
import { CodeViewer, MarkdownArticle } from "@/components/skill-viewers";
import { useSkillsWorkspace } from "@/components/skills-workspace";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { changeManagedSkill, fetchSkillFile, managedSkillUrl } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { useLocale } from "@/lib/i18n";
import { skillTitle } from "@/lib/skill-showcase";
import { useInvalidateSkills } from "@/lib/org-data";
import { isMarkdownPath, resolveSkillFile, SKILL_FILE } from "@/lib/skills-model";
import { skillHref, useSkillsList, type ManagedEntry } from "@/lib/use-skills";

export function ManagedSkillView({ name, requestedFile }: { name: string; requestedFile: string | null }) {
  const { state, reload } = useSkillsList();
  const { t } = useLocale();
  const { orgId } = useWorkbenchOrg();
  if (!orgId || state.status === "loading") return <Skeleton className="m-6 h-24" />;
  if (state.status === "error") return <PageLoadError error={state.error} onRetry={reload} />;
  const skill = state.data.managed.find((entry) => entry.name === name);
  if (!skill) return <p className="p-6">{t("skillsDetailNotFound")}</p>;
  return <ManagedReader key={orgId + name} orgId={orgId} skill={skill} path={resolveSkillFile(skill.files, requestedFile)} />;
}

function ManagedReader({ orgId, skill, path }: { orgId: string; skill: ManagedEntry; path: string }) {
  const { t, locale } = useLocale();
  const { isAdmin, skillOverview } = useSkillsWorkspace();
  const { pluginPreview } = useWorkbenchOrg();
  const router = useRouter();
  const invalidate = useInvalidateSkills();
  const [copyOpen, setCopyOpen] = React.useState(false);
  const [target, setTarget] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [copyError, setCopyError] = React.useState<string | null>(null);
  const url = managedSkillUrl(orgId, skill.name);
  const source = pluginPreview && !skillOverview && path === SKILL_FILE;
  const manifest = path === SKILL_FILE && !source;
  const fileUrl = url + "?" + new URLSearchParams({ file: path });
  const file = useSWR(manifest ? null : fileUrl, fetchSkillFile);
  const detail = useSWR(manifest ? url : null, async (key: string) => {
    const response = await fetch(key);
    if (!response.ok) throw new Error((await response.json()).error);
    return response.json() as Promise<{ instructions: string; ignoredFields: string[]; connectors: string[] }>;
  });

  async function toggle(enabled: boolean, undo = true) {
    setBusy(true);
    const response = await changeManagedSkill(orgId, skill.name, { enabled });
    if (response.status === 200) {
      await invalidate(orgId);
      toast.success(t(enabled ? "skillsTurnedOn" : "skillsTurnedOff", { name: skill.name }), undo ? {
        action: { label: t("skillsUndo"), onClick: () => void toggle(!enabled, false) },
      } : undefined);
    } else {
      toast.error(t(errorCopyKey(String(response.body.error))));
    }
    setBusy(false);
  }

  async function copy(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setCopyError(null);
    const response = await changeManagedSkill(orgId, skill.name, { target });
    if (response.status === 200) {
      await invalidate(orgId, target);
      setCopyOpen(false);
      router.push(skillHref(target));
    } else {
      setCopyError(t(errorCopyKey(String(response.body.error))));
    }
    setBusy(false);
  }

  function openCopy() {
    setTarget("");
    setCopyError(null);
    setCopyOpen(true);
  }

  const copyDialog = (
    <Dialog open={copyOpen} onOpenChange={(next) => { if (!busy) setCopyOpen(next); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("skillsManagedCopy")}</DialogTitle>
          <DialogDescription>{t("skillsManagedCopyHelp")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={copy} className="space-y-4">
          <label className="block space-y-2 text-sm">
            <span>{t("skillsCopyName")}</span>
            <Input value={target} required maxLength={64} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder={skill.name + "-team"} onChange={(event) => setTarget(event.target.value)} />
          </label>
          {copyError ? <p role="alert" className="text-sm text-destructive">{copyError}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setCopyOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" disabled={busy || !target || target === skill.name}>{t("skillsManagedCopy")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );

  const error = detail.error?.message || file.data?.error || file.error?.message;
  if (skillOverview) {
    if (error) return <PageLoadError error={error} onRetry={() => void detail.mutate()} />;
    if (!detail.data) return <Skeleton className="m-6 h-24" />;
    return (
      <>
        <ManagedSkillOverview skill={skill} detail={detail.data} orgId={orgId} busy={busy}
          onCopy={openCopy} onToggle={() => void toggle(!skill.enabled)} />
        {copyDialog}
      </>
    );
  }
  return (
    <div className="flex min-h-svh min-w-0 flex-col bg-card">
      <header className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2 md:px-8">
        <Breadcrumb items={[{ href: "/skills", label: t("skillsManagedRoot") }, { href: skillHref(skill.name, undefined, true), label: skillTitle(skill.name, "managed", locale) }]} current={path} />
        <div className="flex flex-wrap items-center gap-2">
          <a className={buttonVariants({ variant: "ghost", size: "sm" })} href={url + "?download=1"} download={skill.name + ".zip"}>
            <Download />{t("skillsDownloadZip")}
          </a>
          {isAdmin ? (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void toggle(!skill.enabled)}>
                <Power />{t(skill.enabled ? "skillsTurnOff" : "skillsTurnOn")}
              </Button>
              <Button variant="outline" size="sm" onClick={openCopy}><Copy />{t("skillsManagedCopy")}</Button>
            </>
          ) : null}
        </div>
      </header>
      {!skill.enabled ? <p className="border-b border-border bg-sidebar px-4 py-3 text-sm md:px-8">{t("skillsOffNotice")}</p> : null}
      {skill.shadowed ? <p className="border-b border-border bg-sidebar px-4 py-3 text-sm md:px-8">{t("skillsShadowed")}</p> : null}
      {error ? <PageLoadError error={error} onRetry={() => void (manifest ? detail.mutate() : file.mutate())} /> :
        manifest && detail.data ? (
          <>
            <SkillPlaybookBanner
              name={skill.name}
              description={skill.description}
              source="managed"
              enabled={skill.enabled}
              shadowed={skill.shadowed}
              files={skill.files}
            />
            {detail.data.ignoredFields?.length ? <p className="mx-auto w-full max-w-[844px] px-4 pt-3 md:px-8">{t("skillsIgnoredFields", { fields: detail.data.ignoredFields.join(", ") })}</p> : null}
            {detail.data.connectors?.length ? <SkillAccounts providers={detail.data.connectors} /> : null}
            <MarkdownArticle source={detail.data.instructions} />
          </>
        ) : file.data?.text != null ? (
          !source && isMarkdownPath(path) ? <MarkdownArticle source={file.data.text} /> : <CodeViewer path={path} text={file.data.text} />
        ) : file.data ? (
          <a className={buttonVariants({ variant: "outline", className: "m-6 self-start" })} href={fileUrl} download={path.split("/").pop()}>
            <Download />{t("skillsFileDownload")}
          </a>
        ) : <Skeleton className="m-6 h-24" />}

      {copyDialog}
    </div>
  );
}
