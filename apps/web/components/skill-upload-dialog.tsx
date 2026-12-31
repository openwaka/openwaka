"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, Upload } from "lucide-react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { SkillImportPreview } from "@/components/skill-import-preview";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { importSkill, type SkillImportSource } from "@/lib/api/real-client";
import type { SkillImportResult } from "@/lib/api/skill-types";
import { errorCopyKey } from "@/lib/error-copy";
import { skillErrorText } from "@/lib/skill-error-text";
import { useLocale } from "@/lib/i18n";
import { useInvalidateSkills } from "@/lib/org-data";
import { sourceFromDrop, sourceFromPicked } from "@/lib/skill-upload-source";
import { skillHref } from "@/lib/use-skills";

type Refusal = { code: string; reason: string | null; name: string | null };

type PluginHandoff = {
  source: { zip: File } | { github: string; commit: string };
  back: () => void;
};

/** The "Upload skill" dialog (admins): pick a folder or ZIP, see what it holds from a dry run, confirm to add it. */
export function SkillUploadDialog({ open, onOpenChange, plugin }: {
  open: boolean; onOpenChange: (open: boolean) => void; plugin?: PluginHandoff;
}) {
  // The dialog closes only when idle; a running check or upload finishes first.
  const [busy, setBusy] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (busy && !next ? undefined : onOpenChange(next))}>
      <DialogContent showCloseButton={!!plugin && !busy} className="max-h-[calc(100dvh-2rem)] overflow-y-auto max-sm:p-5 sm:max-w-[520px]">
        <UploadBody plugin={plugin} setBusy={setBusy} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function UploadBody({ setBusy, onClose, plugin }: {
  setBusy: (busy: boolean) => void; onClose: () => void; plugin?: PluginHandoff;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const { orgId } = useWorkbenchOrg();
  const invalidateSkills = useInvalidateSkills();
  const [phase, setPhase] = React.useState<"pick" | "checking" | "review" | "uploading">(plugin ? "checking" : "pick");
  const [source, setSource] = React.useState<SkillImportSource | null>(null);
  const [result, setResult] = React.useState<SkillImportResult | null>(null);
  const [refusal, setRefusal] = React.useState<Refusal | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const folderInput = React.useRef<HTMLInputElement>(null);
  const [github, setGithub] = React.useState("");
  const [choices, setChoices] = React.useState<{ github: string; commit: string; paths: string[] } | null>(null);
  const zipInput = React.useRef<HTMLInputElement>(null);

  const refused = (status: number, body: Record<string, unknown>): Refusal => ({
    code: typeof body.error === "string" ? body.error : `HTTP ${status}`,
    reason: typeof body.reason === "string" ? body.reason : null,
    name: typeof body.name === "string" ? body.name : null,
  });

  const entryPoint = plugin ? "plugin_preview" : undefined;
  const checked = React.useRef(false);
  const previewHandoff = React.useEffectEvent(() => {
    if (plugin && orgId && !checked.current) {
      checked.current = true;
      void check(plugin.source);
    }
  });
  React.useEffect(() => previewHandoff(), [orgId]);

  async function check(next: SkillImportSource | null) {
    if (!next || !orgId) return;
    setBusy(true);
    setRefusal(null);
    setPhase("checking");
    const res = await importSkill(orgId, next, { dryRun: true, entryPoint });
    setBusy(false);
    if (res.status === 200 && typeof res.body.name === "string") {
      setSource("github" in next ? { github: typeof res.body.github === "string" ? res.body.github : next.github, commit: String(res.body.commit), directory: String(res.body.directory) } : next);
      setResult(res.body as unknown as SkillImportResult);
      setPhase("review");
    } else if ("github" in next && res.status === 200 && Array.isArray(res.body.directories) && typeof res.body.commit === "string") {
      setChoices({ github: typeof res.body.github === "string" ? res.body.github : next.github, commit: res.body.commit, paths: res.body.directories });
      setPhase("pick");
    } else {
      setRefusal(refused(res.status, res.body));
      setPhase("pick");
    }
  }

  async function confirm() {
    if (!source || !orgId || !result) return;
    setBusy(true);
    setRefusal(null);
    setPhase("uploading");
    const res = await importSkill(orgId, source, { overwrite: result.exists, entryPoint });
    if (res.status === 200 && typeof res.body.name === "string") {
      await invalidateSkills(orgId, res.body.name);
      setBusy(false);
      onClose();
      router.push(skillHref(res.body.name));
      return;
    }
    setBusy(false);
    setRefusal(refused(res.status, res.body));
    setPhase("review");
  }

  function reselect() {
    if (plugin && !choices) return plugin.back();
    if (!plugin) setChoices(null);
    setSource(null);
    setResult(null);
    setRefusal(null);
    setPhase("pick");
  }

  const directories = choices ? (
    <fieldset className="grid gap-1.5">
      <legend className="pb-1 text-sm font-medium">{t("skillsChooseDirectory")}</legend>
      {choices.paths.map((directory) => (
        <Button key={directory} variant="outline" disabled={phase !== "pick"} className="h-auto justify-start whitespace-normal break-all text-left"
          onClick={() => void check({ github: choices.github, commit: choices.commit, directory })}>{directory || "/"}</Button>
      ))}
    </fieldset>
  ) : null;
  const reviewing = (phase === "review" || phase === "uploading") && result;

  return (
    <>
      {plugin ? <DialogHeader className="min-w-0 pr-8 text-left">
        <DialogTitle className="text-lg">{t("pluginSkillOnly")}</DialogTitle>
        <DialogDescription className="text-xs [overflow-wrap:anywhere]">{"zip" in plugin.source ? plugin.source.zip.name : plugin.source.github}</DialogDescription>
      </DialogHeader> : <DialogHeader>
        <DialogTitle className="text-lg">{reviewing ? t("skillsConfirmTitle") : t("skillsUploadTitle")}</DialogTitle>
        {reviewing ? <DialogDescription className="sr-only">{t("skillsUploadIntro")}</DialogDescription> : <DialogDescription className="leading-[1.55] text-foreground/80">{t("skillsUploadIntro")}</DialogDescription>}
      </DialogHeader>}

      {reviewing ? (
        <>
          <SkillImportPreview result={result} />
          {plugin && <p className="rounded-lg bg-muted p-3 text-sm">{t("pluginSkillDestination")}</p>}
        </>
      ) : plugin ? (
        phase === "checking" ? <p role="status">{t("skillsChecking")}</p> : directories
      ) : (
        <>
          <div
            data-testid="skill-drop-zone"
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              if (phase === "pick") void sourceFromDrop(event.dataTransfer).then(check);
            }}
            className={cn("flex flex-col items-center gap-4 rounded-xl border border-dashed border-subtle-foreground bg-background px-5 py-8 text-center", dragging && "border-primary bg-accent")}
          >
            {phase === "checking" ? <Loader2 className="size-6 animate-spin text-muted-foreground" aria-hidden /> : <Upload className="size-6 text-muted-foreground" aria-hidden />}
            <p className="text-md font-medium text-foreground">{phase === "checking" ? t("skillsChecking") : t("skillsDropTitle")}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="outline" disabled={phase === "checking"} onClick={() => folderInput.current?.click()}>
                {t("skillsChooseFolder")}
              </Button>
              <Button variant="outline" disabled={phase === "checking"} onClick={() => zipInput.current?.click()}>
                {t("skillsChooseZip")}
              </Button>
            </div>
            <input
              ref={folderInput}
              type="file"
              multiple
              hidden
              data-testid="skill-folder-input"
              {...({ webkitdirectory: "" } as Record<string, string>)}
              onChange={(event) => {
                void check(sourceFromPicked(event.target.files, "folder"));
                event.target.value = "";
              }}
            />
            <input
              ref={zipInput}
              type="file"
              accept=".zip,application/zip"
              hidden
              data-testid="skill-zip-input"
              onChange={(event) => {
                void check(sourceFromPicked(event.target.files, "zip"));
                event.target.value = "";
              }}
            />
          </div>
          <div className="space-y-2">
            <label className="block text-sm font-medium" htmlFor="github-skill-url">{t("skillsGitHubUrl")}</label>
            <div className="flex flex-wrap gap-2">
              <Input className="min-w-48 flex-1" type="url" id="github-skill-url" value={github} disabled={phase !== "pick"}
                placeholder="https://github.com/…"
                onChange={(event) => { setGithub(event.target.value); setChoices(null); }} />
              <Button variant="outline" disabled={!github.trim() || phase !== "pick"} onClick={() => void check({ github: github.trim() })}>
                {t("skillsCheckRepository")}
              </Button>
            </div>
            {directories}
          </div>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-2sm leading-[1.55] text-foreground/80">
            <li>{t("skillsRuleFolder")}</li>
            <li>{t("skillsRuleOne")}</li>
            <li>{t("skillsRuleLimits")}</li>
          </ul>
        </>
      )}
      {refusal ? <RefusalNotice refusal={refusal} /> : null}

      <DialogFooter className="pt-0">
        {reviewing ? (
          <>
            {!plugin && <Button variant="ghost" disabled={phase === "uploading"} onClick={onClose}>{t("cancel")}</Button>}
            <Button variant="outline" disabled={phase === "uploading"} onClick={reselect}>
              {t(plugin ? "pluginBack" : "skillsReselect")}
            </Button>
            <Button variant={result.exists ? "destructive" : "default"} disabled={phase === "uploading" || refusal?.code === "skill_exists"} onClick={() => void confirm()}>
              {phase === "uploading" ? <Loader2 className="animate-spin" /> : null}
              {phase === "uploading" ? t("skillsUploading") : t(result.exists ? "skillsReplace" : plugin ? "pluginAddSkill" : "skillsUpload")}
            </Button>
          </>
        ) : (
          <Button variant="ghost" disabled={phase === "checking"} className="text-foreground/80" onClick={plugin?.back ?? onClose}>
            {t(plugin ? "pluginBack" : "cancel")}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function RefusalNotice({ refusal }: { refusal: Refusal }) {
  const { t, locale } = useLocale();
  const message = refusal.code === "skill_exists" && refusal.name ? t("skillsErrorExistsNamed", { name: refusal.name }) : t(errorCopyKey(refusal.code));
  return (
    <div role="alert" className="space-y-1 border border-destructive/25 bg-destructive/5 px-3 py-2 text-2sm text-foreground">
      <p>{message}</p>
      {refusal.reason && refusal.code !== "skill_exists" ? <p className="break-words text-muted-foreground">{skillErrorText(refusal.reason, locale)}</p> : null}
    </div>
  );
}
