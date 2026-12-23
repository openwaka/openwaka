"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

/** Follow the dark class on html, like the rest of the UI, regardless of system preference. */
function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  return () => observer.disconnect()
}

function useHtmlTheme(): "light" | "dark" {
  return React.useSyncExternalStore(
    subscribeTheme,
    () => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
    () => "light",
  )
}

/**
 * The single site-wide toast outlet sits at the bottom center to keep the header clear. In chat the message box is there,
 * so toasts go to the top, below the phone header. The popover and border tokens follow dark mode.
 * A success toast can land under the pointer, over the button just used, and hovering keeps it open. Clicks pass through
 * it unless it has a button of its own.
 */
function Toaster(props: ToasterProps) {
  const theme = useHtmlTheme()
  const inChat = usePathname() === "/chat"
  return (
    <Sonner
      theme={theme}
      position={inChat ? "top-center" : "bottom-center"}
      mobileOffset={inChat ? { top: 64 } : undefined}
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
          toast: "font-sans !shadow-overlay data-[type=success]:not-has-[button]:pointer-events-none",
          title: "!font-medium",
          description: "!text-muted-foreground",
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
