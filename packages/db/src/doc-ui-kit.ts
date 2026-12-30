import { DOC_FONT_FACE } from "./doc-font";

/**
 * Inline style and behavior for interactive HTML Docs. `docs.ts` puts it in the head of every published
 * HTML snapshot, before the author's own tags, so the reader, the downloaded file and the PDF look the same.
 *
 * It runs in an opaque sandboxed origin without network access: no URLs except the inline font, no eval, no storage.
 * Colors, radii and type follow the light console theme (`apps/web/app/globals.css`, DESIGN.md).
 * Page-wide defaults have no specificity (`:where`) and go on `html`, so any author rule wins.
 */
const TONES = ["success", "warning", "danger", "info", "neutral"].map((tone) =>
  `:is(.waka-badge,.waka-callout,.waka-progress-bar,.waka-dot):is(.waka-badge-${tone},.waka-callout-${tone},.is-${tone}){` +
  ["bg", "border", "text", "dot"].map((part) => `--tone-${part}:var(--waka-${tone}-${part})`).join(";") + "}").join("\n");

const CSS = String.raw`
:root{
--waka-bg:#fbfbfb;--waka-surface:#ffffff;--waka-surface-subtle:#f7f7f7;--waka-surface-hover:#efefef;--waka-border:#e5e5e5;--waka-border-subtle:#ededed;--waka-border-strong:#d6d6d6;--waka-border-hover:#bdbdbd;
--waka-text:#111111;--waka-text-secondary:#5e5e5e;--waka-text-muted:#5e5e5e;
--waka-accent:#1029d6;--waka-accent-hover:#0c20b0;--waka-accent-soft:#e6eafd;--waka-accent-text:#1029d6;
--waka-success-bg:rgba(18,122,58,.1);--waka-success-border:rgba(18,122,58,.25);--waka-success-text:#127a3a;--waka-success-dot:#1f9d55;
--waka-warning-bg:#fff3dc;--waka-warning-border:rgba(232,163,23,.4);--waka-warning-text:#8a5300;--waka-warning-dot:#e8a317;
--waka-danger-bg:rgba(180,35,24,.1);--waka-danger-border:rgba(180,35,24,.25);--waka-danger-text:#b42318;--waka-danger-dot:#b42318;
--waka-info-bg:rgba(16,41,214,.08);--waka-info-border:rgba(16,41,214,.25);--waka-info-text:#1029d6;--waka-info-dot:#1029d6;
--waka-neutral-bg:#f4f4f4;--waka-neutral-border:#e5e5e5;--waka-neutral-text:#111111;--waka-neutral-dot:#8a8a8a;
--chart-1:#1029d6;--chart-2:#5468e3;--chart-3:#1f9d55;--chart-4:#e8a317;--chart-5:#8a8a8a;
--waka-radius-sm:6px;--waka-radius-md:8px;--waka-radius-lg:12px;
--waka-shadow-sm:0 0 0 transparent;--waka-shadow-popover:0 12px 32px rgba(17,17,17,.12);
--waka-ring:0 0 0 1px var(--waka-accent)}
:where(html){background:var(--waka-bg);color:var(--waka-text);font:15px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
:where(body:has(.waka-doc)){margin:0}
:where(.waka-doc,.waka-doc *){box-sizing:border-box}
[class*="waka-"][hidden]{display:none!important}
.tabular-nums,.num{font-variant-numeric:tabular-nums}

.waka-doc{position:relative;max-width:1080px;margin:0 auto;padding:28px 24px 48px}
.waka-header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:24px}
:where(.waka-header) h1{margin:0;font-size:26px;font-weight:600;line-height:32px;letter-spacing:-.02em}
:where(.waka-header) p{margin:4px 0 0;font-size:14px;color:var(--waka-text-muted)}
.waka-grid{display:grid;gap:16px;margin-bottom:16px}
.waka-grid>*{min-width:0}
.cols-2{grid-template-columns:repeat(2,minmax(0,1fr))}
.cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}
.cols-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.waka-card,.waka-kpi{background:var(--waka-surface);border:1px solid var(--waka-border);border-radius:var(--waka-radius-lg);padding:20px}
.waka-card-header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 12px;margin-bottom:14px}
.waka-card-title{margin:0;font-size:15px;font-weight:600;line-height:1.4}
.waka-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:16px}
:where(.waka-toolbar) label{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--waka-text-secondary)}

.waka-kpi{padding:16px 20px;font-size:12px;font-weight:500;color:var(--waka-text-muted)}
.waka-kpi-value{margin:4px 0 2px;font-size:26px;font-weight:600;line-height:32px;letter-spacing:-.02em;color:var(--waka-text);font-variant-numeric:tabular-nums}
.waka-kpi-meta{font-weight:400}

select[data-waka-enhanced]{position:absolute!important;width:1px!important;height:1px!important;min-width:0!important;margin:0!important;padding:0!important;border:0!important;opacity:0!important;pointer-events:none!important}
.waka-select-wrap{display:inline-block;max-width:100%;vertical-align:middle}
.waka-select-wrap .waka-select-trigger{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-width:120px;height:36px;padding:0 10px 0 12px;background:#fff;border:1px solid var(--waka-border-strong);border-radius:var(--waka-radius-md);font-size:14px;line-height:20px;color:var(--waka-text);cursor:pointer;-webkit-tap-highlight-color:transparent}
.waka-select-wrap .waka-select-trigger:hover{border-color:var(--waka-border-hover)}
.waka-select-wrap .waka-select-trigger:focus-visible,.waka-select-wrap .waka-select-trigger[aria-expanded="true"]{border-color:var(--waka-accent);box-shadow:var(--waka-ring)}
.waka-select-wrap .waka-select-trigger:disabled{opacity:.5;cursor:not-allowed;border-color:var(--waka-border)}
.waka-select-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.waka-select-label::after{content:attr(data-size);display:block;height:0;overflow:hidden;visibility:hidden}
.waka-select-wrap svg{flex:none;width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.waka-select-trigger svg{color:var(--waka-text-muted)}
.waka-select-menu{position:fixed;inset:auto;margin:0;z-index:1000;box-sizing:border-box;max-width:calc(100vw - 16px);max-height:280px;overflow-y:auto;overscroll-behavior:contain;padding:4px;background:#fff;border:1px solid var(--waka-border);border-radius:10px;box-shadow:var(--waka-shadow-popover)}
.waka-select-group{padding:8px 8px 4px;font-size:12px;font-weight:500;color:var(--waka-text-muted)}
.waka-select-menu .waka-select-option{all:unset;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:32px;padding:6px 8px;border-radius:var(--waka-radius-sm);font-size:14px;line-height:20px;color:var(--waka-text);cursor:pointer}
.waka-select-menu .waka-select-option.is-focused{background:var(--waka-surface-hover)}
.waka-select-menu .waka-select-option[aria-selected="true"]{background:var(--waka-accent-soft);color:var(--waka-accent-text);font-weight:500}
.waka-select-menu .waka-select-option.is-focused[aria-selected="true"]{box-shadow:inset 0 0 0 1px var(--waka-info-border)}
.waka-select-menu .waka-select-option:disabled{opacity:.45;cursor:not-allowed}
.waka-select-option svg{visibility:hidden}
.waka-select-option[aria-selected="true"] svg{visibility:visible}

.waka-tabs{display:inline-flex;flex-wrap:wrap;max-width:100%;gap:2px;padding:3px;background:var(--waka-surface-hover);border-radius:10px}
.waka-tab,.waka-pill,.waka-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;margin:0;border:1px solid transparent;font-family:inherit;font-size:14px;font-weight:500;line-height:1;white-space:nowrap;text-decoration:none;cursor:pointer}
.waka-tab{height:30px;padding:0 12px;background:transparent;border-radius:var(--waka-radius-sm);color:var(--waka-text-secondary)}
.waka-tab:hover{color:var(--waka-text)}
.waka-tab[aria-selected="true"],.waka-tab.is-active{background:#fff;border-color:var(--waka-border);color:var(--waka-text)}
.waka-pills{display:flex;flex-wrap:wrap;gap:8px}
.waka-pill{height:32px;padding:0 13px;background:#fff;border-color:var(--waka-border-strong);font-size:13px;border-radius:9999px;color:var(--waka-text-secondary)}
.waka-pill:hover{background:var(--waka-neutral-bg);border-color:var(--waka-border-hover)}
.waka-pill[aria-pressed="true"],.waka-pill.is-active{background:var(--waka-accent-soft);border-color:var(--waka-info-border);color:var(--waka-accent-text)}
.waka-btn{height:36px;padding:0 14px;background:#fff;border-color:var(--waka-border-strong);border-radius:var(--waka-radius-md);color:var(--waka-text)}
.waka-btn:hover{background:var(--waka-neutral-bg);border-color:var(--waka-border-hover)}
.waka-btn-primary{background:var(--waka-accent);border-color:var(--waka-accent);color:#fff}
.waka-btn-primary:hover{background:var(--waka-accent-hover);border-color:var(--waka-accent-hover)}
.waka-btn-ghost{background:transparent;border-color:transparent}
.waka-btn-ghost:hover{background:var(--waka-neutral-bg);border-color:transparent}
.waka-btn:disabled,.waka-pill:disabled,.waka-tab:disabled{opacity:.5;cursor:not-allowed}
:is(.waka-tab,.waka-pill,.waka-btn,.waka-table th):focus-visible{outline:2px solid var(--waka-accent);outline-offset:2px}
.waka-table th:focus-visible{outline-offset:-2px}
.waka-input,:where(.waka-doc) :where(input[type="search"],input[type="text"]):where(:not([class])){height:36px;max-width:100%;margin:0;padding:0 12px;background:#fff;border:1px solid var(--waka-border-strong);border-radius:var(--waka-radius-md);font-family:inherit;font-size:14px;color:var(--waka-text);-webkit-appearance:none;appearance:none}
:is(.waka-input,.waka-doc input)::placeholder{color:var(--waka-text-muted);opacity:1}
.waka-input:hover{border-color:var(--waka-border-hover)}
.waka-input:focus,:where(.waka-doc) :where(input[type="search"],input[type="text"]):where(:not([class]):focus){outline:0;border-color:var(--waka-accent);box-shadow:var(--waka-ring)}

.waka-select{min-height:36px;max-width:100%;padding:0 10px;background:#fff;border:1px solid var(--waka-border-strong);border-radius:var(--waka-radius-md);font-family:inherit;font-size:14px;color:var(--waka-text)}

.waka-badge{--tone-bg:var(--waka-neutral-bg);--tone-text:var(--waka-neutral-text);--tone-dot:var(--waka-neutral-dot);display:inline-flex;align-items:center;gap:6px;height:20px;padding:0 8px;background:var(--tone-bg);border-radius:9999px;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;color:var(--tone-text)}
.waka-callout{--tone-bg:var(--waka-neutral-bg);--tone-border:var(--waka-border);margin:16px 0;padding:12px 16px;background:var(--tone-bg);border:1px solid var(--tone-border);border-radius:10px;font-size:14px;color:var(--waka-text)}
.waka-callout:first-child{margin-top:0}
.waka-callout:last-child{margin-bottom:0}
.waka-progress{display:block;width:100%;min-width:64px;height:6px;overflow:hidden;background:var(--waka-border);border-radius:9999px}
.waka-progress-bar{--tone-dot:var(--waka-accent);display:block;height:100%;background:var(--tone-dot);border-radius:inherit}
.waka-dot{flex:none;display:inline-block;width:6px;height:6px;background:var(--tone-dot,var(--waka-neutral-dot));border-radius:50%}
${TONES}
.waka-bar-row{display:grid;grid-template-columns:minmax(72px,160px) minmax(0,1fr) auto;align-items:center;gap:12px;padding:6px 0;font-size:13px}

.waka-table-wrap{position:relative;overflow-x:auto;background:var(--waka-surface);border:1px solid var(--waka-border);border-radius:var(--waka-radius-lg)}
.waka-table{width:100%;margin:0;border-collapse:collapse;font-size:13px}
.waka-table th{padding:10px 14px;background:var(--waka-surface-subtle);border-bottom:1px solid var(--waka-border);font-size:12px;font-weight:500;text-align:left;white-space:nowrap;color:var(--waka-text-muted)}
.waka-table td{padding:12px 14px;border-bottom:1px solid var(--waka-border-subtle);text-align:left;vertical-align:middle}
.waka-table tbody tr:last-child td{border-bottom:0}
.waka-table tbody tr:hover td{background:var(--waka-surface-subtle)}
.waka-table .num{text-align:right}
.waka-table th[data-sort]{cursor:pointer;user-select:none;-webkit-user-select:none}
.waka-table th[data-sort]:hover{color:var(--waka-text)}
.waka-table th[data-sort]::after{content:"\2195";margin-left:4px;opacity:.45}
.waka-table th[aria-sort="ascending"]::after{content:"\2191";opacity:1}
.waka-table th[aria-sort="descending"]::after{content:"\2193";opacity:1}
.waka-empty{padding:40px 16px;font-size:13px;text-align:center;color:var(--waka-text-muted)}

@media (max-width:900px){.cols-3,.cols-4{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:640px){.waka-doc{padding:20px 16px 32px}.cols-2,.cols-3{grid-template-columns:minmax(0,1fr)}.waka-grid{gap:12px}.waka-kpi{padding:14px 16px}.waka-kpi-value{font-size:24px;line-height:30px}}
@media (pointer:coarse){.waka-input,:where(.waka-doc) :where(input[type="search"],input[type="text"]):where(:not([class])){font-size:16px}}
@media print{
:where(html){background:#fff}
.waka-doc{max-width:none;padding:0}
.waka-select-menu{display:none!important}
.waka-select-wrap .waka-select-trigger{border-color:var(--waka-border-strong)!important;box-shadow:none!important}
.waka-table-wrap{overflow:visible}
.waka-card,.waka-kpi,.waka-callout,.waka-table tr{break-inside:avoid}
[class*="waka-"]{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
`;

/**
 * Upgrades single `<select>` elements to a styled combobox. The select stays in place as the source of truth:
 * picking an option fires its native events, and script writes to `value` or its options update the trigger.
 */
const SCRIPT = String.raw`
(() => {
  const svg = (path) => '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + path + '"/></svg>';
  const el = (tag, className, attrs) => {
    const node = document.createElement(tag);
    node.className = className;
    for (const name in attrs) node.setAttribute(name, attrs[name]);
    return node;
  };
  const controls = new WeakMap(), owners = new WeakMap();
  const nativeOptionSelected = Object.getOwnPropertyDescriptor(HTMLOptionElement.prototype, "selected");
  if (nativeOptionSelected?.set) {
    Object.defineProperty(HTMLOptionElement.prototype, "selected", {
      configurable: true, enumerable: true,
      get() { return nativeOptionSelected.get.call(this); },
      set(value) { nativeOptionSelected.set.call(this, value); const sel = this.closest?.("select"); if (sel) controls.get(sel)?.sync(); },
    });
  }
  let count = 0;

  function enhance(select) {
    const id = "waka-select-" + ++count;
    const wrap = el("span", "waka-select-wrap");
    const trigger = el("button", "waka-select-trigger", { type: "button", role: "combobox", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": id });
    const label = el("span", "waka-select-label");
    const menu = el("div", "waka-select-menu", { id, role: "listbox", popover: "manual", hidden: "" });
    const name = select.getAttribute("aria-label") || [...select.labels].map((node) =>
      [...node.childNodes].filter((child) => !child.contains(select)).map((child) => child.textContent).join(" ")).join(" ").trim() || select.title;
    if (name) for (const node of [trigger, menu]) node.setAttribute("aria-label", name);
    trigger.innerHTML = svg("m4 6 4 4 4-4");
    trigger.prepend(label);
    wrap.append(trigger, menu);
    wrap.style.width = select.style.width;
    let items = [], active = -1, typed = "", typedAt = 0;

    const sync = () => {
      const text = select.selectedOptions[0]?.label ?? "";
      if (label.textContent !== text) label.textContent = text;
      // The longest option sets the width, so the trigger does not jump between choices.
      label.dataset.size = [...select.options].reduce((longest, option) => option.label.length > longest.length ? option.label : longest, "");
      // Write only real changes: the observer below reports a repeated true and would loop.
      const disabled = select.matches(":disabled");
      if (trigger.disabled !== disabled) trigger.disabled = disabled;
      const hidden = select.hidden || getComputedStyle(select).display === "none";
      if (wrap.hidden !== hidden) wrap.hidden = hidden;
      for (const item of items) item.node.setAttribute("aria-selected", item.option.selected);
    };
    const place = () => {
      const box = trigger.getBoundingClientRect(), below = innerHeight - box.bottom - 12, above = box.top - 12;
      menu.style.minWidth = box.width + "px";
      menu.style.maxHeight = "";
      const up = menu.offsetHeight > below && above > below;
      menu.style.maxHeight = Math.min(280, Math.max(up ? above : below, 96)) + "px";
      menu.style.left = Math.max(8, Math.min(box.left, document.documentElement.clientWidth - menu.offsetWidth - 8)) + "px";
      menu.style.top = (up ? box.top - menu.offsetHeight - 4 : box.bottom + 4) + "px";
    };
    const reposition = (event) => { if (event.target !== menu) place(); };
    const focusItem = (index, scroll = true) => {
      items[active]?.node.classList.remove("is-focused");
      active = index;
      const node = items[index]?.node;
      if (!node) return trigger.removeAttribute("aria-activedescendant");
      node.classList.add("is-focused");
      trigger.setAttribute("aria-activedescendant", node.id);
      if (scroll) node.scrollIntoView({ block: "nearest" });
    };
    const move = (from, step) => {
      let index = from;
      while (items[index]?.node.disabled) index += step;
      if (items[index]) focusItem(index);
    };
    const outside = (event) => { if (!wrap.contains(event.target)) close(); };
    const close = () => {
      if (typeof menu.hidePopover === "function" && menu.matches(":popover-open")) menu.hidePopover();
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      trigger.removeAttribute("aria-activedescendant");
      document.removeEventListener("pointerdown", outside, true);
      removeEventListener("scroll", reposition, true);
      removeEventListener("resize", reposition);
    };
    const open = () => {
      let group;
      items = [];
      menu.replaceChildren();
      for (const option of select.options) {
        if (option.hidden) continue;
        const parent = option.parentElement;
        if (parent !== group && parent.localName === "optgroup") {
          const heading = el("div", "waka-select-group", { role: "presentation" });
          heading.textContent = parent.label;
          menu.append(heading);
        }
        group = parent;
        const node = el("button", "waka-select-option", { type: "button", role: "option", tabindex: "-1", id: id + "-" + items.length });
        const text = el("span", "");
        text.textContent = option.label;
        node.innerHTML = svg("m3.5 8.5 3 3 6-7");
        node.prepend(text);
        node.disabled = option.disabled || parent.disabled === true;
        const index = items.push({ node, option }) - 1;
        node.addEventListener("click", () => pick(index));
        node.addEventListener("pointermove", () => { if (active !== index) focusItem(index, false); });
        menu.append(node);
      }
      sync();
      menu.hidden = false;
      if (typeof menu.showPopover === "function" && !menu.matches(":popover-open")) menu.showPopover();
      trigger.setAttribute("aria-expanded", "true");
      place();
      document.addEventListener("pointerdown", outside, true);
      addEventListener("scroll", reposition, true);
      addEventListener("resize", reposition);
      active = -1;
      move(Math.max(0, items.findIndex((item) => item.option.selected)), 1);
    };
    const pick = (index) => {
      const option = items[index]?.option;
      close();
      if (!option || option.selected) return;
      option.selected = true;
      sync();
      for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, { bubbles: true }));
    };

    // Keep focus on the trigger while the pointer uses the menu.
    wrap.addEventListener("mousedown", (event) => event.preventDefault());
    trigger.addEventListener("click", () => {
      trigger.focus();
      if (menu.hidden) open(); else close();
    });
    trigger.addEventListener("blur", close);
    // Firefox clicks a button on Space keyup even when keydown was handled.
    trigger.addEventListener("keyup", (event) => { if (event.key === " ") event.preventDefault(); });
    trigger.addEventListener("keydown", (event) => {
      const { key } = event;
      if (event.ctrlKey || event.metaKey || (event.altKey && !key.startsWith("Arrow"))) return;
      const closed = menu.hidden;
      if (key === "Tab") return close();
      if (key === "Escape") {
        if (closed) return;
        event.stopPropagation();
        close();
      } else if (key === "Enter" || (key === " " && !typing())) {
        if (closed) open(); else pick(active);
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        if (closed) open(); else move(active + (key === "ArrowDown" ? 1 : -1), key === "ArrowDown" ? 1 : -1);
      } else if (key === "Home" || key === "End") {
        if (closed) open();
        if (key === "Home") move(0, 1); else move(items.length - 1, -1);
      } else if (key.length === 1) {
        typed = typing() ? typed + key.toLowerCase() : key.toLowerCase();
        typedAt = Date.now();
        if (closed) open();
        const match = items.findIndex((item) => !item.node.disabled && item.option.label.trim().toLowerCase().startsWith(typed));
        if (match >= 0) focusItem(match);
      } else return;
      event.preventDefault();
    });
    const typing = () => typed !== "" && Date.now() - typedAt < 600;

    // A label or script can still focus the select itself.
    select.addEventListener("focus", () => trigger.focus());
    for (const type of ["input", "change"]) select.addEventListener(type, sync);
    for (const key of ["value", "selectedIndex"]) {
      const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, key);
      Object.defineProperty(select, key, {
        configurable: true, enumerable: true,
        get() { return native.get.call(this); },
        set(value) { native.set.call(this, value); sync(); },
      });
    }
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    select.setAttribute("data-waka-enhanced", "");
    new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ["style", "class"] });
    controls.set(select, { wrap, sync });
    owners.set(wrap, select);
  }

  function enhanceSelects() {
    // Drop controls whose select was removed, and copies made by cloneNode or innerHTML.
    for (const wrap of document.querySelectorAll(".waka-select-wrap")) if (!owners.get(wrap)?.isConnected) wrap.remove();
    for (const select of document.querySelectorAll("select:not([multiple]):not([data-native])")) {
      if (!controls.has(select)) enhance(select);
      const { wrap, sync } = controls.get(select);
      if (select.nextSibling !== wrap) select.after(wrap);
      sync();
    }
  }
  window.WakaUI = { enhanceSelects };

  const start = () => {
    enhanceSelects();
    new MutationObserver(enhanceSelects).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "label"] });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
`;

/** Drop indentation and comment lines from the published copy. */
const compact = (code: string) => code.replace(/^\s*\/\/.*$/gm, "").replace(/\n\s*/g, "\n");

export const DOC_UI_KIT = `<style data-waka-ui-kit>${DOC_FONT_FACE}${compact(CSS)}</style><script data-waka-ui-kit>${compact(SCRIPT)}</script>`;
