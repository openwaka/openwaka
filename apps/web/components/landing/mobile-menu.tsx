"use client";

import { LocalePicker } from "@/components/locale-picker";
import type { Locale } from "@/lib/locale";
import * as React from "react";
import Link from "next/link";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

const ITEM = "rounded-md px-3 py-2.5 text-[15px] font-medium hover:bg-[#F4F4F4] aria-[current=page]:bg-[#F4F4F4]";

type DrawerLink = { href: string; label: string; current?: boolean };

/**
 * The narrow-screen drawer includes Base UI's dialog and the workbench Sheet. Together they outweigh the rest of
 * the landing page JS, so landing-nav.tsx loads this file on demand.
 */
export function MobileMenu({
  open,
  onOpenChange,
  title,
  closeLabel,
  sections,
  signInLabel,
  locale,
  onChangeLocale,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  closeLabel: string;
  /**
   * Groups of links: the Product, Solutions and Resources menus under their names. Solutions
   * also has its playbooks as headed lists by category (`groups`) and a closing link to the playbook library (`more`).
   */
  sections: { title?: string; links: DrawerLink[]; groups?: { title: string; links: DrawerLink[] }[]; more?: DrawerLink }[];
  /** Null when signed in, which hides the sign-in link. */
  signInLabel: string | null;
  locale: Locale;
  /** Absent on a page that exists in one language only: no language picker. */
  onChangeLocale?: (locale: Locale) => void;
  finalFocus: React.RefObject<HTMLButtonElement | null>;
}) {
  const item = (link: DrawerLink, tone = "") =>
    link.href.startsWith("#") ? (
      <a key={link.href} href={link.href} className={ITEM} onClick={() => onOpenChange(false)}>
        {link.label}
      </a>
    ) : (
      <Link key={link.href} href={link.href} aria-current={link.current ? "page" : undefined} className={`${ITEM} ${tone}`} onClick={() => onOpenChange(false)}>
        {link.label}
      </Link>
    );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-72" closeLabel={closeLabel} finalFocus={finalFocus}>
        <SheetTitle className="px-5 pt-5 text-sm text-[#5E5E5E]">{title}</SheetTitle>
        <div className="flex min-h-0 flex-col overflow-y-auto px-3 py-3">
          {sections.map((section, index) => (
            <div key={section.title ?? index} className={`flex flex-col ${index > 0 ? "mt-2 border-t border-[#E5E5E5] pt-2" : ""}`}>
              {section.title ? <p className="px-3 pt-1.5 pb-1 text-xs font-semibold text-[#68645b]">{section.title}</p> : null}
              {section.links.map((link) => item(link))}
              {section.groups?.map((group) => (
                <React.Fragment key={group.title}>
                  <p className="px-3 pt-3 pb-1 text-xs text-[#68645b]">{group.title}</p>
                  {group.links.map((link) => item(link))}
                </React.Fragment>
              ))}
              {section.more ? item(section.more, "text-[#1029D6]") : null}
            </div>
          ))}
          <div className="my-2 border-t border-[#E5E5E5]" />
          {signInLabel ? (
            <Link href="/login" className={ITEM}>
              {signInLabel}
            </Link>
          ) : null}
          {onChangeLocale ? <LocalePicker locale={locale} onChange={onChangeLocale} className="min-h-11 w-full px-3" /> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
