"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { SkillUploadDialog } from "@/components/skill-upload-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useLocale } from "@/lib/i18n";
import { isSkillsPath, skillHref, skillNameFromPath, teamSkillFileHref } from "@/lib/use-skills";

type Guard = { discard: () => void };

type SkillsWorkspace = {
  /** The drawer and the full sidebar show the skills list instead of the main navigation. */
  skillsNav: boolean;
  teamOverview: boolean;
  /** The back row was used: the main navigation shows even though the page is a skills page. */
  showMainNav: () => void;
  /** The Skills item of the main navigation was used: the skills list is back. */
  showSkillsNav: () => void;
  isAdmin: boolean;
  openUpload: () => void;
  /** Runs `proceed`, after asking when an editor holds unsaved changes (the editor is closed and its draft dropped first). */
  confirmLeave: (proceed: () => void) => void;
  /** An editor with unsaved changes registers here; `discard` closes it. Pass null when there is nothing to lose. */
  setGuard: (guard: Guard | null) => void;
};

const SkillsWorkspaceContext = React.createContext<SkillsWorkspace | null>(null);

export function useSkillsWorkspace(): SkillsWorkspace {
  const context = React.useContext(SkillsWorkspaceContext);
  if (!context) throw new Error("useSkillsWorkspace must be used within SkillsWorkspaceProvider.");
  return context;
}

/**
 * Opens `file` of the skill (`SKILL.md` when omitted). Another file of the open skill only changes the URL, with the History
 * API: no server round trip. Another skill is a navigation. Needs the app router, so only the skills pages use it
 * (the provider itself must render without one: the shell's landmark test does).
 */
export function useOpenSkillFile() {
  const router = useRouter();
  const { pluginPreview } = useWorkbenchOrg();
  return React.useCallback(
    (name: string, file?: string, managed = false) => {
      const href = pluginPreview && !managed && file ? teamSkillFileHref(name, file) : skillHref(name, file, managed);
      if (window.location.pathname === skillHref(name)) window.history.pushState(null, "", href);
      else router.push(href);
    },
    [router, pluginPreview],
  );
}

/** Registers an editor's unsaved state: while `dirty`, leaving the page or the file asks first. `discard` must close the editor and be stable (a `useCallback`). */
export function useUnsavedGuard(dirty: boolean, discard: () => void) {
  const { setGuard } = useSkillsWorkspace();
  React.useEffect(() => {
    if (!dirty) return;
    setGuard({ discard });
    return () => setGuard(null);
  }, [dirty, discard, setGuard]);
}

/**
 * State shared by the skills sidebar (in the shell) and the skills pages: whether the main navigation or the skills sidebar
 * shows, the upload dialog, and the guard that keeps unsaved edits from being lost by a click on any link, the back row or a reload.
 */
export function SkillsWorkspaceProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  const { t } = useLocale();
  const { role, pluginPreview } = useWorkbenchOrg();
  const query = useSearchParams();
  const teamOverview = pluginPreview && !!skillNameFromPath(pathname) && !query?.get("file") &&
    !query?.get("submission") && query?.get("source") !== "managed";
  const onSkillsPage = isSkillsPath(pathname);
  const [mainNav, setMainNav] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [guard, setGuardState] = React.useState<Guard | null>(null);
  const [pending, setPending] = React.useState<(() => void) | null>(null);
  const guardRef = React.useRef<Guard | null>(null);
  const bypass = React.useRef(false);

  // Leaving the skills pages resets it: coming back shows the skills list.
  const [wasOnSkillsPage, setWasOnSkillsPage] = React.useState(onSkillsPage);
  if (wasOnSkillsPage !== onSkillsPage) {
    setWasOnSkillsPage(onSkillsPage);
    if (!onSkillsPage) setMainNav(false);
  }

  const setGuard = React.useCallback((next: Guard | null) => {
    guardRef.current = next;
    setGuardState(next);
  }, []);

  const confirmLeave = React.useCallback((proceed: () => void) => {
    if (!guardRef.current) {
      proceed();
      return;
    }
    setPending(() => proceed);
  }, []);

  // Any link while there are unsaved edits (tree, breadcrumb, user menu, org switcher) asks first, then follows the link.
  React.useEffect(() => {
    if (!guard) return;
    const onClick = (event: MouseEvent) => {
      if (bypass.current || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      event.preventDefault();
      event.stopPropagation();
      setPending(() => () => {
        bypass.current = true;
        try {
          anchor.click();
        } finally {
          bypass.current = false;
        }
      });
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [guard]);

  const value = React.useMemo<SkillsWorkspace>(
    () => ({
      teamOverview,
      skillsNav: onSkillsPage && !mainNav,
      showMainNav: () => setMainNav(true),
      showSkillsNav: () => setMainNav(false),
      isAdmin: role === "admin",
      openUpload: () => setUploading(true),
      confirmLeave,
      setGuard,
    }),
    [onSkillsPage, mainNav, role, teamOverview, confirmLeave, setGuard],
  );

  const settle = (discard: boolean) => {
    const proceed = pending;
    setPending(null);
    if (!discard || !proceed) return;
    guardRef.current?.discard();
    proceed();
  };

  return (
    <SkillsWorkspaceContext.Provider value={value}>
      {children}
      <SkillUploadDialog open={uploading} onOpenChange={setUploading} />
      <AlertDialog open={pending !== null} onOpenChange={(open) => (open ? undefined : settle(false))}>
        <AlertDialogContent
          className={teamOverview ? "w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[480px]" : undefined}
          finalFocus={() => document.getElementById("skill-editor") ?? true}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("skillsDiscardTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("skillsDiscardBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className={teamOverview ? "flex-col sm:flex-row-reverse sm:justify-start" : undefined}>
            <AlertDialogCancel variant={teamOverview ? "default" : "outline"}>{t("skillsKeepEditing")}</AlertDialogCancel>
            <AlertDialogAction variant={teamOverview ? "destructive" : "default"} onClick={() => settle(true)}>{t("skillsDiscard")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SkillsWorkspaceContext.Provider>
  );
}
