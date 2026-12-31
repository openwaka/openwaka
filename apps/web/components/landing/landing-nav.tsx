"use client";

import { Illustration } from "@/components/landing/illustration";
import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { ChevronDown, Menu } from "lucide-react";
import { WakaMark } from "@/components/waka-mark";
import type { LandingCopy } from "@/components/landing/copy";
import type { NavMenuItem, NavMenus } from "@/components/landing/product-nav";
import { LANDING_FRAME, PRIMARY_BUTTON } from "@/components/landing/palette";
import { useSignedIn } from "@/components/landing/use-signed-in";
import { CONSOLE_HOME } from "@/lib/auth/post-auth-destination";
import { LocalePicker } from "@/components/locale-picker";
import { getPathname, Link as LocaleLink, usePathname } from "@/i18n/navigation";
import type { Locale } from "@/lib/locale";
import { isLegalPath, OPENWAKA_REPOSITORY_URL, PRICING_PATH, SECURITY_PATH } from "@/lib/landing-path";
import { rememberLocale } from "@/lib/locale-preference";
import { captureEntryClick } from "@/lib/analytics/client";
import { EarlyAccessBanner, useEarlyAccess } from "@/components/landing/early-access";

/** Bundle the drawer separately from the initial JS. The closed menu needs no server-rendered markup. */
const MobileMenu = dynamic(() => import("@/components/landing/mobile-menu").then((mod) => mod.MobileMenu), { ssr: false });

// Match lg:hidden so tablet widths have room for the full Portuguese label.
const NARROW = "(width < 64rem)";

/**
 * On narrow screens, preload the drawer when the browser is idle after hydration. Skip preloading on wide screens.
 * A click loads it immediately.
 * Returning true renders MobileMenu and starts downloading its code.
 */
function useMobileMenuLoad(): [boolean, () => void] {
  const [load, setLoad] = React.useState(false);

  React.useEffect(() => {
    if (load || !window.matchMedia(NARROW).matches) return;
    const start = () => setLoad(true);
    if ("requestIdleCallback" in window) {
      const id = window.requestIdleCallback(start, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(start, 2000);
    return () => clearTimeout(id);
  }, [load]);

  return [load, React.useCallback(() => setLoad(true), [])];
}

/**
 * Save the same cookie and local preference as the workbench switcher (lib/i18n.tsx), then open the localized URL
 * (e.g. /pt-br/solutions/agencies).
 * next-intl's usePathname is the page's path without the language prefix.
 */
function useChangeLocale(): (next: Locale) => void {
  const router = useRouter();
  const pathname = usePathname();

  return React.useCallback((next: Locale) => {
    rememberLocale(next);
    router.replace(getPathname({ href: pathname, locale: next }));
  }, [pathname, router]);
}

/**
 * Product and Solutions disclosures, direct homepage section links and direct community links.
 */
/** `locales` lists the languages this page exists in (all by default); with only one, there is no language picker. */
export function LandingNav({ copy, locale, menus, locales }: { copy: LandingCopy; locale: Locale; menus: NavMenus; locales?: readonly Locale[] }) {
  const signedIn = useSignedIn();
  const access = useEarlyAccess();
  const onChangeLocale = useChangeLocale();
  const pickLanguage = !locales || locales.length > 1;
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [menuLoaded, loadMenu] = useMobileMenuLoad();
  const menuButton = React.useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const legal = isLegalPath(pathname);
  const applying = !signedIn && !legal && access;
  const entryHref = signedIn ? CONSOLE_HOME : applying ? applying.href : "/login";

  // Homepage sections (in the Resources menu). On the homepage they stay on the page; from any other public page they go
  // back to the homepage in the same language.
  const base = pathname === "/" ? "" : getPathname({ href: "/", locale });
  const sections = menus.resources.sections.map((section) => ({ href: `${base}${section.anchor}`, label: section.label, blurb: section.blurb }));
  // The Docs are a separate site (their own root layout), so their link is a plain one, in this language when they have it.
  const docsHref = menus.resources.docs.localized ? getPathname({ href: menus.resources.docs.href, locale }) : menus.resources.docs.href;
  const localized = (href: string) => getPathname({ href, locale });
  const trustHref = localized(SECURITY_PATH);
  const directLinks = [
    { href: "/integrations", label: copy.nav.integrations },
    ...(legal ? [] : [{ href: PRICING_PATH, label: copy.nav.pricing }]),
    ...(menus.resources.partners ? [menus.resources.partners] : []),
  ];
  /** A menu page as a drawer link: its address in the page's language, marked when it is the current page. */
  const drawerLink = (item: { href: string; label: string }) => ({ href: localized(item.href), label: item.label, current: pathname === item.href });

  return (
    <header className="sticky top-0 z-30">
      <EarlyAccessBanner />
      {/* `relative`: the Solutions menu's panel spans this frame (NavDropdown anchor="frame"). */}
      <div className={`${LANDING_FRAME} relative flex items-center gap-x-2 lg:grid lg:min-w-max lg:grid-cols-[auto_1fr_auto] lg:gap-x-3 lg:pt-0 xl:gap-x-5`}>
        <LocaleLink href="/" className="flex shrink-0 items-center gap-2">
          <WakaMark className="size-8 xl:size-9" />
          <span className="leading-none">Setall</span>
        </LocaleLink>

        <nav className="hidden items-center justify-self-center gap-x-3 lg:flex xl:gap-x-6" aria-label={copy.nav.menu}>
          <NavDropdown id="nav-product" label={menus.product.label} wide>
            <div className="grid gap-2 sm:grid-cols-[232px_minmax(0,1fr)]">
              <LocaleLink
                href={menus.product.overview.href}
                aria-current={pathname === menus.product.overview.href ? "page" : undefined}
                className="group flex flex-col gap-2.5 rounded-lg bg-[#f9f3e7] p-5 transition-colors hover:bg-[#F0F0F0]"
              >
                <Illustration scene="product" className="mx-auto max-w-36" />
                <span className="text-[15px] font-semibold">{menus.product.overview.label}</span>
                <span className="text-pretty text-[13px] leading-[1.55] text-[#5E5E5E]">{menus.product.overview.blurb}</span>
                <span className="mt-auto text-[13px] font-medium text-[#1029D6] group-hover:underline">{menus.product.overview.link} →</span>
              </LocaleLink>
              <ul className="flex flex-col">
                {menus.product.items.map((item) => (
                  <li key={item.href}><MenuLink item={item} current={pathname === item.href} /></li>
                ))}
                <li>
                  <a href={trustHref} className={MENU_LINK}>
                    <span className="text-sm font-medium">{menus.product.trust.label}</span>
                    <span className="text-[13px] text-[#5E5E5E]">{menus.product.trust.blurb}</span>
                  </a>
                </li>
              </ul>
              <div className="flex gap-5 border-t border-[#E5E5E5] px-3 pt-2 text-sm sm:col-span-2">
                <a href={docsHref} className="hover:underline">{menus.resources.docs.label}</a>
                <LocaleLink href={menus.resources.support.href} className="hover:underline">{menus.resources.support.label}</LocaleLink>
              </div>
            </div>
          </NavDropdown>
          <NavDropdown id="nav-solutions" label={menus.solutions.label} anchor="frame">
            <div className="grid gap-y-3 sm:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[248px_minmax(0,1fr)]">
              <div className="border-r border-[#E5E5E5] pr-2">
                <MenuGroup id="nav-solutions-audiences" label={menus.solutions.audiences.label} items={menus.solutions.audiences.items} pathname={pathname} />
              </div>
              <div className="grid gap-1 sm:grid-cols-2 sm:pl-2 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
                {menus.solutions.categories.map((category) => (
                  <MenuGroup key={category.id} id={`nav-solutions-${category.id}`} label={category.label} items={category.items} pathname={pathname} />
                ))}
              </div>
            </div>
            <div className="mt-2 border-t border-[#E5E5E5] pt-2">
              <LocaleLink
                href={menus.solutions.all.href}
                aria-current={pathname === menus.solutions.all.href ? "page" : undefined}
                className="inline-block px-3 py-2 text-[13px] font-medium text-[#1029D6] underline-offset-4 hover:underline"
              >
                {menus.solutions.all.label} →
              </LocaleLink>
            </div>
          </NavDropdown>
          <NavDropdown id="nav-resources" label={menus.resources.label} anchor="frame">
            <div className="grid grid-cols-3 gap-6 p-3">
              <div>
                <a href={docsHref} className={MENU_LINK}>
                  <strong>{menus.resources.docs.label}</strong>
                  <span className="text-sm text-[#5E5E5E]">{menus.resources.docs.blurb}</span>
                </a>
                <LocaleLink href={menus.resources.templates.href} aria-current={pathname === menus.resources.templates.href ? "page" : undefined} className={MENU_LINK}>
                  {menus.resources.templates.label}
                </LocaleLink>
                <a href={`${OPENWAKA_REPOSITORY_URL}/releases`} className={MENU_LINK}>{copy.source.releases} ↗</a>
                {menus.resources.partners && <MenuLink item={menus.resources.partners} current={pathname === menus.resources.partners.href} />}
                <MenuLink item={menus.resources.support} current={pathname === menus.resources.support.href} />
              </div>
              <div>
                <a href={`${base}#compare`} className={MENU_LINK}>{copy.compare.title}</a>
                {sections.map((section) => (
                  <a key={section.href} href={section.href} className={MENU_LINK}>
                    <strong>{section.label}</strong>
                    <span className="text-sm text-[#5E5E5E]">{section.blurb}</span>
                  </a>
                ))}
              </div>
              <LocaleLink href={menus.solutions.all.href} className="flex flex-col items-center justify-center rounded-xl bg-[#f9f3e7] py-3 text-center font-semibold hover:text-[#142cc6]">
                <Illustration scene="library" className="max-w-44" />
                {menus.solutions.all.label} →
              </LocaleLink>
            </div>
          </NavDropdown>
          {directLinks.map(({ href, label }) => (
            <LocaleLink key={href} href={href} aria-current={pathname === href ? "page" : undefined} className={NAV_LABEL}>
              {label}
            </LocaleLink>
          ))}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap sm:gap-2 lg:ml-0 lg:gap-1 xl:gap-2">
          <div role="group" aria-label={copy.nav.community} className="hidden items-center gap-0.5 min-[380px]:flex sm:gap-1 lg:gap-0.5 xl:gap-1">
            <a href="https://discord.gg/2gqB7tdAzh" aria-label={copy.nav.joinDiscord} title={copy.nav.joinDiscord}
              className="inline-flex size-9 items-center justify-center rounded-full text-[#686b71] transition-colors hover:text-[#5865F2] focus-visible:outline-2 focus-visible:outline-offset-2 lg:size-7 xl:size-9">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="size-5 shrink-0 lg:size-4 xl:size-5">
                <path d="M20.317 4.37a19.8 19.8 0 0 0-4.885-1.515 13.7 13.7 0 0 0-.626 1.286 18.3 18.3 0 0 0-5.425 0 13.5 13.5 0 0 0-.633-1.286 19.7 19.7 0 0 0-4.89 1.519C.765 9.05-.073 13.61.346 18.11a19.9 19.9 0 0 0 5.993 3.029 14.5 14.5 0 0 0 1.281-2.085 12.9 12.9 0 0 1-2.017-.963l.5-.389c3.89 1.813 8.11 1.813 11.95 0l.503.39c-.646.38-1.322.704-2.021.964.368.728.797 1.424 1.28 2.082a19.9 19.9 0 0 0 6-3.03c.49-5.217-.838-9.737-3.498-13.738ZM8.02 15.33c-1.17 0-2.13-1.076-2.13-2.39s.94-2.393 2.13-2.393c1.195 0 2.15 1.086 2.13 2.393 0 1.314-.94 2.39-2.13 2.39Zm7.97 0c-1.17 0-2.13-1.076-2.13-2.39s.94-2.393 2.13-2.393c1.195 0 2.15 1.086 2.13 2.393 0 1.314-.935 2.39-2.13 2.39Z" />
              </svg>
            </a>
            <a href={OPENWAKA_REPOSITORY_URL} aria-label={copy.nav.github} title={copy.nav.github}
              className="inline-flex size-9 items-center justify-center rounded-full transition-opacity hover:opacity-100 opacity-75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1029D6] lg:size-7 xl:size-9">
              <Image src="/brands/integrations/github.svg" width={20} height={20} alt="" className="lg:size-4 xl:size-5" />
            </a>
          </div>
          {pickLanguage ? <LocalePicker locale={locale} onChange={onChangeLocale} className="hidden lg:inline-flex lg:gap-1 lg:px-1 lg:text-[12px] xl:gap-1.5 xl:px-1.5 xl:text-[13px]" /> : null}
          <div className="flex items-center gap-1.5 sm:ml-1 sm:gap-3 sm:pl-3 lg:ml-0 lg:gap-2 lg:border-l lg:border-[#dedfe2] lg:pl-2 xl:ml-1 xl:gap-3 xl:pl-3">
            {signedIn || legal ? null : (
              <Link href="/login" className="hidden h-9 items-center text-[13px] font-medium transition-colors hover:text-[#5E5E5E] sm:inline-flex lg:text-[12.5px] xl:text-[13px]">
                {copy.signIn}
              </Link>
            )}
            <Link href={entryHref} className={`h-9 rounded-[6px] px-2.5 text-[13px] sm:px-4 lg:px-2.5 lg:text-[12.5px] xl:px-4 xl:text-[13px] ${PRIMARY_BUTTON}`} onClick={() => captureEntryClick(signedIn, "navigation", entryHref, applying ? entryHref : CONSOLE_HOME)}>
              {signedIn ? copy.openConsole : legal ? copy.signIn : applying ? applying.copy.short : copy.start}
            </Link>
          </div>
          <button
            ref={menuButton}
            type="button"
            className="-mr-2 flex size-9 items-center justify-center text-[#111111] lg:hidden"
            aria-label={copy.nav.menu}
            aria-haspopup="dialog"
            aria-expanded={mobileOpen}
            onClick={() => {
              loadMenu();
              setMobileOpen(true);
            }}
          >
            <Menu className="size-5" />
          </button>
          {menuLoaded ? (
            <MobileMenu
              open={mobileOpen}
              onOpenChange={setMobileOpen}
              title={copy.nav.menu}
              closeLabel={locale === "zh" ? "关闭" : locale === "pt-BR" ? "Fechar" : locale === "de" ? "Schließen" : "Close"}
              sections={[
                {
                  title: menus.product.label,
                  links: [drawerLink(menus.product.overview), ...menus.product.items.map(drawerLink), { href: trustHref, label: menus.product.trust.label }],
                },
                {
                  title: menus.solutions.label,
                  links: menus.solutions.audiences.items.map(drawerLink),
                  groups: menus.solutions.categories.map((category) => ({ title: category.label, links: category.items.map(drawerLink) })),
                  more: drawerLink(menus.solutions.all),
                },
                { links: directLinks.map(drawerLink) },
                {
                  title: menus.resources.label,
                  links: [
                    { href: docsHref, label: menus.resources.docs.label },
                    drawerLink(menus.resources.templates),
                    ...sections.filter(({ label }) => label !== copy.nav.integrations).map(({ href, label }) => ({ href, label })),
                    { href: `${base}#compare`, label: copy.compare.title },
                    { href: `${OPENWAKA_REPOSITORY_URL}/releases`, label: copy.source.releases },
                    drawerLink(menus.resources.support),
                  ],
                },
              ]}
              signInLabel={signedIn ? null : copy.signIn}
              locale={locale}
              onChangeLocale={pickLanguage ? onChangeLocale : undefined}
              finalFocus={menuButton}
            />
          ) : null}
        </div>
      </div>
    </header>
  );
}

const NAV_LABEL = "inline-flex items-center gap-1 whitespace-nowrap py-1 text-xs max-[359px]:text-[11px] font-medium text-[#55585e] transition-colors hover:text-[#111111] sm:text-sm lg:py-0 lg:text-[12px] xl:text-sm";

const MENU_LINK = "flex flex-col gap-0.5 rounded-sm px-3 py-2.5 transition-colors hover:bg-[#F4F4F4] aria-[current=page]:bg-[#F4F4F4]";

/** A page in a header menu: its name over one line on what it does. */
function MenuLink({ item, current }: { item: NavMenuItem; current: boolean }) {
  return (
    <LocaleLink href={item.href} aria-current={current ? "page" : undefined} className={MENU_LINK}>
      <span className="text-sm font-medium">{item.label}</span>
      <span className="text-[13px] text-[#5E5E5E]">{item.blurb}</span>
    </LocaleLink>
  );
}

/** A headed list of pages in a header menu: the group's name over its links. */
function MenuGroup({ id, label, items, pathname }: { id: string; label: string; items: NavMenuItem[]; pathname: string }) {
  return (
    <div>
      <p id={id} className="px-3 py-1.5 text-xs font-medium text-[#68645b]">{label}</p>
      <ul aria-labelledby={id} className="flex flex-col">
        {items.map((item) => (
          <li key={item.href}><MenuLink item={item} current={pathname === item.href} /></li>
        ))}
      </ul>
    </div>
  );
}

/** Hover delays: open quickly when the pointer rests on the label, close only after it has clearly left the menu. */
const OPEN_DELAY = 80;
const CLOSE_DELAY = 220;

/**
 * A disclosure menu in the header: a button that shows and hides a panel of links. It opens on click or on mouse hover,
 * and closes on Escape (focus returns to the button), on a click outside, or when focus leaves it. The panel is always in
 * the HTML (hidden while closed), so its links are there without JavaScript and for crawlers. No Base UI popover: the
 * landing page's first-load JS stays small (lib/landing-bundle.test.ts).
 *
 * `anchor="frame"` is for a menu too wide to hang under its own button: the panel spans the header's content frame (the
 * nearest positioned ancestor) and starts at the same height as the other menus' panels.
 */
function NavDropdown({
  id,
  label,
  wide = false,
  anchor = "button",
  children,
}: {
  id: string;
  label: string;
  wide?: boolean;
  anchor?: "button" | "frame";
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const root = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A click on a label the hover has just opened keeps the menu open instead of closing it again.
  const hovered = React.useRef(false);

  const later = (next: boolean, delay: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      hovered.current = next;
      setOpen(next);
    }, delay);
  };

  React.useEffect(() => () => clearTimeout(timer.current), []);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className={anchor === "frame" ? undefined : "lg:relative"}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") later(true, OPEN_DELAY);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") later(false, CLOSE_DELAY);
      }}
      onBlur={(event) => {
        if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={(event) => {
          clearTimeout(timer.current);
          const keep = hovered.current && event.detail > 0;
          hovered.current = false;
          if (!keep) setOpen((value) => !value);
        }}
        className={`${NAV_LABEL} aria-expanded:text-[#111111]`}
      >
        {label}
        <ChevronDown aria-hidden className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} strokeWidth={2} />
      </button>
      {/* The padding bridges the gap under the button, so the pointer can move into the panel without closing it. */}
      {/* The frame is 64px tall and the button's line 20px, so `top-1/2 mt-2.5` is the button's bottom edge. */}
      {/* Choosing a link closes the menu: a link to a section of this page (`#faq`) scrolls without leaving the page. */}
      <div
        id={id}
        hidden={!open}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("a")) return;
          clearTimeout(timer.current);
          hovered.current = false;
          setOpen(false);
        }}
        className={`absolute z-40 pt-2 ${anchor === "frame" ? "inset-x-3 top-full sm:inset-x-6 lg:top-1/2 lg:mt-2.5" : "inset-x-3 top-full lg:right-auto lg:-left-4"}`}>
        <div className={`max-h-[75svh] overflow-y-auto rounded-xl border border-[#E5E5E5] bg-white p-2 shadow-[0_16px_40px_rgba(17,17,17,0.10)] ${wide ? "lg:w-[620px]" : ""}`}>{children}</div>
      </div>
    </div>
  );
}
