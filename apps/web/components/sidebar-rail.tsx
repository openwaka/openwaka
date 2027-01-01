"use client";

import * as React from "react";
import Link from "next/link";
import { useRender } from "@base-ui/react/use-render";
import { Lock } from "lucide-react";
import { cn } from "cn";

import { useAppearance } from "@/components/appearance";
import { useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsWide } from "@/hooks/use-mobile";
import { useLocale } from "@/lib/i18n";

/**
 * The sidebar beside the page: 88px with names under the icons. Who chose the wide one has 248px with names beside the icons
 * and the conversations below, from 1024px on (`full`). Who chose icons only has 64px at every width.
 */
export function useRail() {
  const { sidebar } = useAppearance().appearance;
  const iconsOnly = sidebar === "icons";
  const full = useIsWide() && sidebar === "wide";
  return { iconsOnly, full, width: full ? "15.5rem" : iconsOnly ? "4rem" : "5.5rem" };
}

/** Whether the navigation is a list of rows, as in the drawer and the full sidebar, and not the narrow one. */
export function useNavRows() {
  const { isMobile } = useSidebar();
  const { full } = useRail();
  return isMobile || full;
}

/** What every block of the narrow sidebar shares: as wide as the sidebar allows, with the focus ring outside it. */
export const RAIL_BLOCK =
  "flex w-full cursor-default flex-col items-center rounded-md text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

/** 6px on both sides of a block: the sidebar's 1px border counts as part of the right one. */
export const RAIL_INSET = "-mr-px px-1.5";

type RailItemProps = {
  icon: React.ComponentType<{ className?: string }>;
  name: string;
  short?: string;
  /** The pages of daily work stand out from the ones that set things up. */
  strong?: boolean;
  locked?: boolean;
  isActive?: boolean;
  children?: React.ReactNode;
};

/**
 * One item of the narrow sidebar: an icon over its name. `short` is a shorter name for a word that does not fit; the full
 * one is then in the tooltip and read aloud, as it is for every item when the member chose icons only. `children` is the
 * count at the corner of the icon. `render` is the link or the button.
 */
function RailItem({ render, icon: Icon, name, short = name, strong = false, locked = false, isActive = false, children }: RailItemProps & { render: React.ReactElement }) {
  const { t } = useLocale();
  const { iconsOnly } = useRail();
  const prominent = strong && !locked;
  const item = useRender({ render, props: {
    className: cn(
      RAIL_BLOCK,
      "relative gap-1 text-center hover:bg-accent hover:text-foreground",
      iconsOnly ? "h-10 justify-center" : "min-h-12.5 pt-2 pb-1",
      prominent ? "font-medium text-sidebar-strong" : "text-muted-foreground",
      isActive && "bg-sidebar-accent font-semibold text-foreground hover:bg-sidebar-accent",
    ),
    children: (
      <>
        <Icon className={cn("size-[18px] shrink-0", isActive ? "stroke-[2.1]" : prominent ? "stroke-[1.9]" : "stroke-[1.7]", locked && !isActive && "text-subtle-foreground")} />
        {iconsOnly ? <span className="sr-only">{name}</span> : short === name ? <span>{name}</span> : <><span aria-hidden>{short}</span><span className="sr-only">{name}</span></>}
        {children}
        {locked ? <Lock role="img" aria-label={t("navLocked")} className="absolute top-0 left-[calc(50%+7px)] size-3 text-muted-foreground" /> : null}
      </>
    ),
  } });
  if (short === name && !iconsOnly) return item;
  return (
    <Tooltip>
      <TooltipTrigger render={item} />
      <TooltipContent side="right" sideOffset={8} className="px-2 py-1">{name}</TooltipContent>
    </Tooltip>
  );
}

/** An item that leads to a page. */
export function RailLink({ icon, name, short, strong, locked, isActive, children, ...props }: Omit<React.ComponentProps<typeof Link>, "className"> & RailItemProps & { isActive: boolean }) {
  const ref = React.useRef<HTMLAnchorElement>(null);
  // On a short screen the navigation scrolls, and the open page may be further down.
  React.useEffect(() => {
    if (isActive) ref.current?.scrollIntoView({ block: "nearest" });
  }, [isActive]);
  return <RailItem {...{ icon, name, short, strong, locked, isActive, children }} render={<Link {...props} ref={ref} aria-current={isActive ? "page" : undefined} />} />;
}

/** An item that opens something over the page, so it never looks like the open page. */
export function RailButton({ icon, name, children, ...props }: Omit<React.ComponentProps<"button">, "className" | "name"> & Pick<RailItemProps, "icon" | "name" | "children">) {
  return <RailItem {...{ icon, name, children }} render={<button type="button" {...props} />} />;
}
