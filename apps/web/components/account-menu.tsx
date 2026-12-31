"use client";

import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Menu } from "@base-ui/react/menu";
import { cn } from "cn";

const itemClass =
  "flex min-h-8 w-full cursor-default items-center gap-2 rounded-sm px-2 py-1 text-left text-sm outline-none select-none data-[highlighted]:bg-muted data-[disabled]:opacity-50 max-md:min-h-11";

type MenuSide = "top" | "bottom" | "left" | "right";
type MenuAlign = "start" | "center" | "end";

/**
 * The account and team menus in the sidebar share the Base UI Menu.
 * Arrow keys open the menu and move focus. Escape closes it and returns focus to the trigger.
 */
export function AccountMenu({
  label,
  side,
  align = "start",
  sideOffset = 4,
  popupClassName,
  trigger,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  side: MenuSide;
  align?: MenuAlign;
  sideOffset?: number;
  popupClassName?: string;
  trigger: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Menu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <Menu.Trigger render={trigger} />
      <Menu.Portal>
        <Menu.Positioner
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className="isolate z-50 outline-none"
        >
          <Menu.Popup
            aria-label={label}
            className={cn(
              "max-h-(--available-height) overflow-y-auto overscroll-contain rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-overlay outline-none",
              popupClassName,
            )}
          >
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function AccountMenuItem({ className, ...props }: ComponentProps<typeof Menu.Item>) {
  return <Menu.Item className={cn(itemClass, className)} {...props} />;
}

export function AccountMenuLink({ className, ...props }: ComponentProps<typeof Menu.LinkItem>) {
  return <Menu.LinkItem className={cn(itemClass, className)} closeOnClick {...props} />;
}

/** Items under a heading that is not an item itself. A screen reader names the group when it enters it. */
export function AccountMenuGroup({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="flex items-center gap-2 px-2 py-1.5 text-sm">{label}</Menu.GroupLabel>
      {children}
    </Menu.Group>
  );
}

export function AccountMenuSeparator() {
  return <Menu.Separator className="my-1 h-px bg-divider-subtle" />;
}
