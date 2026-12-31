const FIELD = "input, textarea, select, [contenteditable=true]";
/**
 * What takes the keys while it is over the page. Base UI marks a popup that is closing with `data-closed`, and gives a select the
 * role on the list inside. A tooltip takes no keys, so it is not one of them.
 */
const POPUP = ":is([role=dialog], [role=alertdialog], [role=menu]):not([data-closed]), [data-open] [role=listbox], dialog[open]";

/** Whether what the member types goes to something other than `own`: another field, or a dialog, menu or popup that is open. */
export function keysElsewhere(own: Element | null): boolean {
  const at = document.activeElement;
  return (at !== own && !!at?.matches(FIELD)) || !!document.querySelector(POPUP);
}
