"use client"

import type * as React from "react"
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

import { useHtmlTheme } from "@/hooks/use-html-theme"

/**
 * The single site-wide toast outlet sits at the bottom center to keep the header clear. Where the page has a message box,
 * toasts stand above it and in line with it (see use-composer-room). The popover and border tokens follow dark mode.
 */
function Toaster(props: ToasterProps) {
  const theme = useHtmlTheme()
  return (
    <Sonner
      theme={theme}
      position="bottom-center"
      offset={{ bottom: "calc(var(--composer-room, 12px) + 12px)" }}
      mobileOffset={{ bottom: "calc(var(--composer-room, 4px) + 12px)" }}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4 text-success-dot" />,
        info: <InfoIcon className="size-4 text-muted-foreground" />,
        warning: <TriangleAlertIcon className="size-4 text-warning-dot" />,
        error: <OctagonXIcon className="size-4 text-destructive" />,
        loading: <Loader2Icon className="size-4 animate-spin text-muted-foreground" />,
      }}
      toastOptions={{
        classNames: {
          toast: "font-sans !shadow-overlay",
          title: "!font-medium",
          description: "!text-muted-foreground",
          // Like a small secondary button. Sonner's own is a solid block, and its focus ring is black on the dark theme.
          actionButton: "!h-7 !min-h-0 !rounded-sm !bg-muted !px-3 !text-2sm !text-foreground hover:!bg-accent focus-visible:!shadow-none focus-visible:!outline-2 focus-visible:!outline-solid focus-visible:!outline-offset-2 focus-visible:!outline-ring max-md:!relative max-md:!h-9 max-md:!px-4 max-md:after:absolute max-md:after:-inset-1",
        },
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius-lg)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
