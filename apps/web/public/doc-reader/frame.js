// Runs inside the snapshot the reader page frames, in an opaque origin without the viewer's session
// (components/doc-reader.tsx). Opened directly, the snapshot keeps its own links.
if (window.parent !== window) {
  requestAnimationFrame(() => parent.postMessage({ type: "waka:doc-ready" }, "*"));
  // Attachment clicks pass only the file name to the reader page, which downloads it with the session.
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[data-doc-attachment]") : null;
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    parent.postMessage({ type: "waka:doc-attachment", name: link.getAttribute("data-doc-attachment") }, "*");
  });
  // The toolbar's Attachments item scrolls to the snapshot's own attachment list.
  window.addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.type !== "waka:doc-show-attachments") return;
    document.getElementById("doc-attachments")?.scrollIntoView({ block: "start" });
  });
}
