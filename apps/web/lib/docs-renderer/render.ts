import {
  DOC_ASSET_MAX_BYTES,
  DOC_ASSET_PATH,
  DOC_ATTACHMENT_MAX_BYTES,
  DOC_MAX_ASSETS,
  DOC_MAX_ATTACHMENTS,
  DOC_MAX_BYTES,
  DOC_SNAPSHOT_SHA256,
  DOC_SOURCE_MAX_BYTES,
  DocError,
  docSourceFingerprintFromDigests,
  isHttpsDocImage,
  isValidDocAttachmentName,
  type DocAsset,
  type DocAttachmentDigest,
} from "@waka/db";
import { createHighlighterCore, type HighlighterCore } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import bash from "@shikijs/langs/bash";
import css from "@shikijs/langs/css";
import htmlLang from "@shikijs/langs/html";
import javascript from "@shikijs/langs/javascript";
import json from "@shikijs/langs/json";
import python from "@shikijs/langs/python";
import sql from "@shikijs/langs/sql";
import typescript from "@shikijs/langs/typescript";
import vitesseLight from "@shikijs/themes/vitesse-light";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

import { endBareUrls } from "../bare-urls";
import { escapeHtml } from "../email";
import docsTheme from "../generated/docs-theme.json";
import { validateDocImageBytes } from "./image-meta";
import { docBody, type DocLocale, type HastNode, type HastProperties, type RenderedAttachment, type TocEntry } from "./page-shell";

const MAX_AST_NODES = 100_000;
const MAX_AST_DEPTH = 100;
const MAX_HIGHLIGHT_BLOCK_CHARS = 20_000;
const MAX_HIGHLIGHT_TOTAL_CHARS = 80_000;
const MAX_MERMAID_BLOCK_CHARS = 20_000;
const MAX_MERMAID_TOTAL_CHARS = 200_000;
const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

const CODE_THEME = {
  ...vitesseLight,
  tokenColors: (vitesseLight.tokenColors ?? []).map((rule) =>
    rule.settings?.foreground?.toLowerCase() === "#a0ada0"
      ? { ...rule, settings: { ...rule.settings, foreground: "#737873" } }
      : rule,
  ),
};

const LANG_LABELS: Record<string, string> = {
  javascript: "JavaScript",
  typescript: "TypeScript",
  json: "JSON",
  python: "Python",
  bash: "Shell",
  css: "CSS",
  html: "HTML",
  sql: "SQL",
  text: "Text",
};

const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  sh: "bash",
  shell: "bash",
  py: "python",
};

const MERMAID_HEADER =
  /^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirement(?:Diagram)?|gitGraph|C4(?:Context|Container|Component|Dynamic|Deployment)|mindmap|timeline|agentflow-beta|swimlane-beta|treeView-beta|eventmodeling|ishikawa(?:-beta)?|venn-beta|usecase-beta|wardley-beta|cynefin-beta|railroad(?:-ebnf|-abnf|-peg)?-beta|info|sankey(?:-beta)?|xychart(?:-beta)?|block(?:-beta)?|packet(?:-beta)?|kanban|architecture(?:-beta)?|radar-beta|treemap(?:-beta)?)\b/i;

const markdownParser = unified().use(remarkParse).use(remarkGfm, { singleTilde: false });
const htmlSerializer = unified().use(rehypeStringify);

let highlighterPromise: Promise<HighlighterCore> | undefined;

function getHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= createHighlighterCore({
    themes: [CODE_THEME],
    langs: [javascript, typescript, json, python, bash, css, htmlLang, sql],
    engine: createJavaScriptRegexEngine(),
  }).catch((error) => {
    highlighterPromise = undefined;
    throw error;
  });
  return highlighterPromise;
}

function extractMermaidHeader(source: string): string | undefined {
  const lines = source.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;
  if (lines[i]?.trim() === "---") {
    i++;
    while (i < lines.length && lines[i]!.trim() !== "---") i++;
    if (i < lines.length) i++;
  }
  while (i < lines.length) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("%%")) {
      i++;
      continue;
    }
    return trimmed;
  }
  return undefined;
}

function walk(root: HastNode, fn: (node: HastNode) => void): void {
  const stack: Array<{ node: HastNode; depth: number }> = [{ node: root, depth: 0 }];
  let count = 0;
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (++count > MAX_AST_NODES || depth > MAX_AST_DEPTH) {
      throw new DocError("invalid_doc");
    }
    fn(node);
    const children = node.children;
    if (children) {
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push({ node: children[i]!, depth: depth + 1 });
      }
    }
  }
}

function el(tagName: string, properties: HastProperties, children: HastNode[]): HastNode {
  return { type: "element", tagName, properties, children };
}

function txt(value: string): HastNode {
  return { type: "text", value };
}

function plain(node: HastNode): string {
  return node.value ?? (node.children ?? []).map(plain).join("");
}

function classListOf(node: HastNode): string[] {
  const raw = node.properties?.className;
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string");
  if (typeof raw === "string") return raw.split(/\s+/).filter(Boolean);
  return [];
}

/**
 * Pick UI chrome language ("Contents", "Copy", footnotes) from the document itself first so an English report
 * published by a Chinese-locale user still gets English reader chrome, while Portuguese users get pt-BR chrome.
 */
export function detectDocLocale(title: string, markdown: string, fallbackLocale?: string | null): DocLocale {
  if (CJK_RE.test(title) || CJK_RE.test(markdown)) return "zh";
  if (fallbackLocale === "pt-BR") return "pt-BR";
  if (fallbackLocale === "de") return "de";
  return "en";
}

function normalizeRuntimeBaseUrl(runtimeBaseUrl?: string): string {
  const raw = runtimeBaseUrl?.trim() ? runtimeBaseUrl.trim().replace(/\/+$/, "") : "/docs-runtime";
  if (!/^(?:https?:\/\/[^\s"'<>]+|\/docs-runtime)$/i.test(raw)) {
    throw new DocError("invalid_doc");
  }
  return raw;
}

function normalizeAttachments(rawAttachments?: DocAttachmentDigest[]): DocAttachmentDigest[] {
  if (!rawAttachments?.length) return [];
  if (rawAttachments.length > DOC_MAX_ATTACHMENTS) throw new DocError("invalid_doc");
  const seen = new Set<string>();
  let total = 0;
  return rawAttachments
    .map((item) => {
      const nameKey = typeof item?.name === "string" ? item.name.toLowerCase() : "";
      if (!item || typeof item.name !== "string" || !isValidDocAttachmentName(item.name) || seen.has(nameKey)) {
        throw new DocError("invalid_doc");
      }
      if (!Number.isSafeInteger(item.size) || item.size <= 0 || item.size > DOC_ATTACHMENT_MAX_BYTES) {
        throw new DocError("invalid_doc");
      }
      if (typeof item.sha256 !== "string" || !DOC_SNAPSHOT_SHA256.test(item.sha256)) {
        throw new DocError("invalid_doc");
      }
      seen.add(nameKey);
      total += item.size;
      if (total > DOC_ATTACHMENT_MAX_BYTES) throw new DocError("invalid_doc");
      return { name: item.name, size: item.size, sha256: item.sha256 };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function renderDocMarkdown(input: {
  title: string;
  markdown: string;
  locale?: DocLocale;
  runtimeBaseUrl?: string;
  docId?: string;
  assets?: DocAsset[];
  attachments?: DocAttachmentDigest[];
  readAsset?: (assetPath: string, remainingBytes: number) => Promise<Uint8Array>;
}): Promise<{ bytes: Buffer; assets: DocAsset[]; warnings: string[] }> {
  const { title, markdown } = input;
  const sourceBytes = Buffer.from(markdown);
  if (!markdown.trim() || markdown.includes("\0") || sourceBytes.byteLength > DOC_SOURCE_MAX_BYTES) {
    throw new DocError("invalid_doc");
  }

  const locale: DocLocale = input.locale ?? detectDocLocale(title, markdown);
  const runtimeBase = normalizeRuntimeBaseUrl(input.runtimeBaseUrl);
  const rawDocId = typeof input.docId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(input.docId) ? input.docId : undefined;
  const attachmentDigests = normalizeAttachments(input.attachments);
  const sourceTree = markdownParser.parse(endBareUrls(markdown)) as unknown as HastNode;

  // Guard AST size and collect Markdown image references before transforms.
  const definitions = new Map<string, HastNode>();
  walk(sourceTree, (node) => {
    if (node.type === "definition" && node.identifier) {
      const key = node.identifier.toLowerCase();
      if (!definitions.has(key)) definitions.set(key, node);
    }
  });

  const referencedAssets = new Set<string>();
  walk(sourceTree, (node) => {
    if (node.type !== "image" && node.type !== "imageReference") return;
    const target = node.url ?? (node.identifier ? definitions.get(node.identifier.toLowerCase())?.url : undefined);
    if (target === undefined) return;
    if (isHttpsDocImage(target)) return;
    const normalized = target.replace(/^\.\//, "");
    if (!DOC_ASSET_PATH.test(normalized)) {
      throw new DocError("unsupported_resources");
    }
    referencedAssets.add(normalized);
  });

  if (referencedAssets.size > DOC_MAX_ASSETS) {
    throw new DocError("invalid_doc");
  }

  const providedAssets = new Map<string, Uint8Array>();
  for (const asset of input.assets ?? []) {
    const normalized = asset.path.replace(/^\.\//, "");
    if (!DOC_ASSET_PATH.test(normalized) || providedAssets.has(normalized)) {
      throw new DocError("invalid_doc");
    }
    providedAssets.set(normalized, asset.bytes);
  }

  const resolvedAssets: DocAsset[] = [];
  const embeddedImages = new Map<string, string>();
  let remainingAssetBytes = DOC_ASSET_MAX_BYTES;
  for (const assetPath of [...referencedAssets].sort()) {
    let assetBytes = providedAssets.get(assetPath);
    if (!assetBytes) {
      if (!input.readAsset) {
        throw new DocError("unsupported_resources");
      }
      assetBytes = await input.readAsset(assetPath, remainingAssetBytes);
    }
    if (!assetBytes.byteLength || assetBytes.byteLength > remainingAssetBytes) {
      throw new DocError("invalid_doc");
    }
    const extension = assetPath.split(".").pop()?.toLowerCase() ?? "";
    const meta = validateDocImageBytes(assetBytes, extension);
    if (!meta) {
      throw new DocError("invalid_doc");
    }
    remainingAssetBytes -= assetBytes.byteLength;
    resolvedAssets.push({ path: assetPath, bytes: assetBytes });
    embeddedImages.set(assetPath, `data:image/${meta.format};base64,${Buffer.from(assetBytes).toString("base64")}`);
  }

  const convert = unified()
    .use(remarkRehype, {
      footnoteLabel: locale === "zh" ? "注释" : locale === "pt-BR" ? "Notas" : locale === "de" ? "Fußnoten" : "Footnotes",
      footnoteBackLabel: locale === "zh" ? "返回正文" : locale === "pt-BR" ? "Voltar ao conteúdo" : locale === "de" ? "Zurück zum Inhalt" : "Back to content",
    })
    .use(rehypeSanitize, { ...defaultSchema, clobber: [] });

  const tree = (await convert.run(sourceTree as never)) as unknown as HastNode;
  const ids = new Set<string>();
  walk(tree, (node) => {
    const id = node.properties?.id;
    if (typeof id === "string" && id) ids.add(id);
  });

  const toc: TocEntry[] = [];
  const headings = new Map<string, string>();
  const warnings: string[] = [];
  const highlighter = await getHighlighter();
  const loadedLanguages = new Set(highlighter.getLoadedLanguages());
  let highlighted = 0;
  let diagramChars = 0;
  let hasMermaid = false;
  const processedPres = new WeakSet<HastNode>();

  walk(tree, (node) => {
    if (node.type !== "element") return;
    const props = (node.properties ??= {});

    if (node.tagName && /^h[1-6]$/.test(node.tagName) && !props.id) {
      const label = plain(node);
      const slug = label.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-|-$/g, "") || "section";
      let id = `h-${slug}`;
      let suffix = 2;
      while (ids.has(id)) id = `h-${slug}-${suffix++}`;
      ids.add(id);
      props.id = id;
      if (!headings.has(slug)) headings.set(slug, id);
      if (node.tagName === "h2" || node.tagName === "h3") {
        toc.push({ id, text: label, depth: node.tagName === "h3" ? 3 : 2 });
      }
    }

    if (node.tagName === "img") {
      const src = typeof props.src === "string" ? props.src : "";
      if (isHttpsDocImage(src)) {
        props.referrerPolicy = "no-referrer";
      } else {
        const dataUrl = embeddedImages.get(src.replace(/^\.\//, ""));
        if (!dataUrl) {
          throw new DocError("unsupported_resources");
        }
        props.src = dataUrl;
      }
      props.loading = "lazy";
    }

    if (node.tagName === "a" && typeof props.href === "string" && /^(https?:|mailto:)/i.test(props.href)) {
      props.target = "_blank";
      props.rel = ["noopener", "noreferrer"];
    }

    if (node.tagName === "pre" && !processedPres.has(node) && node.children?.[0]?.tagName === "code") {
      const code = node.children[0];
      const value = plain(code);
      const requested = classListOf(code).find((c) => c.startsWith("language-"))?.slice(9) ?? "text";
      const requestedLower = requested.toLowerCase();

      if (requestedLower === "mermaid") {
        const header = extractMermaidHeader(value);
        if (
          header &&
          MERMAID_HEADER.test(header) &&
          value.length <= MAX_MERMAID_BLOCK_CHARS &&
          diagramChars + value.length <= MAX_MERMAID_TOTAL_CHARS
        ) {
          diagramChars += value.length;
          if (!hasMermaid) {
            warnings.push("Mermaid syntax is checked by the reader. Open the published document to verify the diagrams.");
          }
          hasMermaid = true;
          const sourcePre = el("pre", { className: ["doc-mermaid-source"] }, [txt(value.replace(/\n$/, ""))]);
          processedPres.add(sourcePre);
          const toolbar = el(
            "div",
            {
              className: ["doc-diagram-toolbar"],
              ariaLabel: locale === "zh" ? "图表缩放控制" : locale === "pt-BR" ? "Controles de zoom do diagrama" : locale === "de" ? "Zoom-Steuerung für das Diagramm" : "Diagram zoom controls",
            },
            [
              el(
                "button",
                {
                  type: "button",
                  className: ["doc-diagram-btn"],
                  "data-diagram-action": "out",
                  ariaLabel: locale === "zh" ? "缩小图表" : locale === "pt-BR" ? "Reduzir zoom" : locale === "de" ? "Verkleinern" : "Zoom out",
                },
                [txt("−")],
              ),
              el(
                "button",
                {
                  type: "button",
                  className: ["doc-diagram-btn", "doc-diagram-zoom-label"],
                  "data-diagram-action": "reset",
                  ariaLabel: locale === "zh" ? "重置缩放" : locale === "pt-BR" ? "Redefinir zoom" : locale === "de" ? "Zoom zurücksetzen" : "Reset zoom",
                },
                [txt("100%")],
              ),
              el(
                "button",
                {
                  type: "button",
                  className: ["doc-diagram-btn"],
                  "data-diagram-action": "in",
                  ariaLabel: locale === "zh" ? "放大图表" : locale === "pt-BR" ? "Ampliar zoom" : locale === "de" ? "Vergrößern" : "Zoom in",
                },
                [txt("+")],
              ),
            ],
          );
          const viewport = el("div", { className: ["doc-diagram-viewport"] }, [
            el("div", { className: ["doc-diagram-stage"] }, [sourcePre]),
          ]);
          Object.assign(
            node,
            el(
              "figure",
              {
                className: ["doc-diagram"],
                role: "figure",
                ariaLabel: locale === "zh" ? "Mermaid 图表" : locale === "pt-BR" ? "Diagrama Mermaid" : locale === "de" ? "Mermaid-Diagramm" : "Mermaid diagram",
              },
              [toolbar, viewport],
            ),
          );
          return;
        }
        warnings.push("Mermaid diagram rendered as plain text (unsupported diagram type or size limit).");
      }

      const lang = LANG_ALIASES[requestedLower] ?? requestedLower;
      let preNode: HastNode;
      if (
        lang !== "text" &&
        loadedLanguages.has(lang) &&
        value.length <= MAX_HIGHLIGHT_BLOCK_CHARS &&
        highlighted + value.length <= MAX_HIGHLIGHT_TOTAL_CHARS
      ) {
        highlighted += value.length;
        const highlightedTree = highlighter.codeToHast(value.replace(/\n$/, ""), { lang, theme: "vitesse-light" }) as unknown as HastNode;
        preNode = highlightedTree.children![0]!;
      } else {
        if (lang !== "text" && requestedLower !== "mermaid") {
          warnings.push(`Code block ${requested} rendered as plain text (unsupported language or highlighting limit).`);
        }
        preNode = el("pre", { tabIndex: 0 }, [el("code", {}, [txt(value.replace(/\n$/, ""))])]);
      }

      processedPres.add(preNode);
      const langLabel = LANG_LABELS[lang] ?? (requested !== "text" ? requested : locale === "zh" ? "文本" : locale === "pt-BR" ? "Texto" : locale === "de" ? "Text" : "Text");
      const copyLabel = locale === "zh" ? "复制" : locale === "pt-BR" ? "Copiar" : locale === "de" ? "Kopieren" : "Copy";
      const copiedLabel = locale === "zh" ? "已复制" : locale === "pt-BR" ? "Copiado" : locale === "de" ? "Kopiert" : "Copied";
      const bar = el("div", { className: ["doc-code-bar"] }, [
        el("span", { className: ["doc-code-lang"] }, [txt(langLabel)]),
        el(
          "button",
          {
            type: "button",
            className: ["doc-code-copy"],
            "data-label-copy": copyLabel,
            "data-label-copied": copiedLabel,
          },
          [txt(copyLabel)],
        ),
      ]);
      Object.assign(node, el("div", { className: ["doc-code-card"] }, [bar, preNode]));
    }
  });

  walk(tree, (node) => {
    if (node.tagName === "a" && typeof node.properties?.href === "string" && node.properties.href.startsWith("#")) {
      let id = node.properties.href.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch {
        // Keep invalid escapes literal.
      }
      if (!ids.has(id) && headings.has(id)) {
        node.properties.href = `#${headings.get(id)}`;
      } else if (!ids.has(id)) {
        warnings.push(`Anchor #${id} has no matching heading.`);
      }
    }

    if (node.children && !classListOf(node).includes("table-scroll")) {
      node.children = node.children.map((child) =>
        child.tagName === "table"
          ? el(
              "div",
              {
                className: ["table-scroll"],
                tabIndex: 0,
                role: "region",
                ariaLabel: locale === "zh" ? "表格" : locale === "pt-BR" ? "Tabela" : locale === "de" ? "Tabelle" : "Table",
              },
              [child],
            )
          : child,
      );
    }
  });

  const renderedAttachments: RenderedAttachment[] = attachmentDigests.length
    ? (() => {
        const snapshot = docSourceFingerprintFromDigests(sourceBytes, resolvedAssets, attachmentDigests);
        return attachmentDigests.map((item) => {
          if (!rawDocId) {
            return { name: item.name, size: item.size, href: "#doc-attachments" };
          }
          const relativePath = `/api/docs/${encodeURIComponent(rawDocId)}/attachments/${encodeURIComponent(item.name)}?snapshot=${snapshot}`;
          const href = /^https?:\/\//i.test(runtimeBase) ? new URL(relativePath, runtimeBase).href : relativePath;
          return { name: item.name, size: item.size, href };
        });
      })()
    : [];

  const shell = docBody({ locale, toc, article: tree.children ?? [], attachments: renderedAttachments });
  const body = htmlSerializer.stringify({ type: "root", children: shell.children } as never);
  const scripts = `${hasMermaid ? `<script defer src="${escapeHtml(runtimeBase)}/v1/mermaid.min.js"></script>` : ""}<script defer src="${escapeHtml(runtimeBase)}/v2/ui.js"></script>`;
  const rendered = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="waka-renderer" content="markdown-v2"><meta name="waka-theme" content="${docsTheme.themeId}"><title>${escapeHtml(title)}</title><style>${docsTheme.css}</style>${scripts}</head><body class="${shell.bodyClassName.join(" ")}">${body}</body></html>`;
  const bytes = Buffer.from(rendered);
  if (bytes.byteLength > DOC_MAX_BYTES) {
    throw new DocError("invalid_doc");
  }
  return { bytes, assets: resolvedAssets, warnings: [...new Set(warnings)].slice(0, 20) };
}
