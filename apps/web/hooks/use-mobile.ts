import * as React from "react"

/** Whether the window is at least this wide. The server cannot know, so it draws the wide page. */
function useMinWidth(width: number) {
  const subscribe = React.useCallback((onStoreChange: () => void) => {
    const mql = window.matchMedia(`(min-width: ${width}px)`)
    mql.addEventListener("change", onStoreChange)
    return () => mql.removeEventListener("change", onStoreChange)
  }, [width])
  return React.useSyncExternalStore(subscribe, () => window.innerWidth >= width, () => true)
}

export const useIsMobile = () => !useMinWidth(768)

/** Room for the sidebar with names beside the icons. */
export const useIsWide = () => useMinWidth(1024)
