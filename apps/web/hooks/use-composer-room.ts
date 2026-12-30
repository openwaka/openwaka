"use client";

import * as React from "react";

/**
 * Tells the page's toasts where its message box stands, so that they never cover it: `--composer-room` is the height from the
 * bottom of the window to the top of the box, and `--composer-center` the middle of it. Goes on the element around the box.
 * While the box shows its list of choices (`listed`), they stand above that.
 */
export function useComposerRoom(active: boolean, listed: boolean) {
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const element = box.current, root = document.documentElement;
    if (!active || !element) return;
    const clear = () => { root.style.removeProperty("--composer-room"); root.style.removeProperty("--composer-center"); };
    const list = listed ? element.querySelector("[role=listbox]") : null;
    const measure = () => {
      const { top, left, width } = element.getBoundingClientRect();
      const room = Math.round(window.innerHeight - (list?.getBoundingClientRect().top ?? top));
      // Hidden, below the fold, or in the middle of a long page.
      if (!width || room <= 0 || room > window.innerHeight * 0.75) return clear();
      root.style.setProperty("--composer-room", `${room}px`);
      root.style.setProperty("--composer-center", `${Math.round(left + width / 2)}px`);
    };
    const resized = new ResizeObserver(measure);
    resized.observe(element);
    resized.observe(root);
    if (list) resized.observe(list);
    window.addEventListener("resize", measure);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", measure);
      clear();
    };
  }, [active, listed]);
  return box;
}
