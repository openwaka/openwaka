"use client";

import * as React from "react";

function subscribe(changed: () => void) {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}

/** False when the browser knows that it has no network. True says nothing about whether a request will arrive. */
export const useOnline = () => React.useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
