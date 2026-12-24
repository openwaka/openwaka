import { parseMarkdown, type Content, type Root } from "chat";

const SEPARATOR: Content = { type: "text", value: ": " };

const plain = (node: Content): string => "value" in node ? node.value : "children" in node ? node.children.map(plain).join("") : "";

const isAddress = (node?: Content) => node?.type === "html" && !node.value.startsWith("<");

/** WhatsApp could read the next characters as a part of the address. */
function spaced(nodes: Content[]): Content[] {
  return nodes.flatMap((node, index) => {
    const next = nodes[index + 1];
    return isAddress(node) && next && next.type !== "break" && !/^[\s.,;:!?)]/.test(plain(next)) ? [node, { type: "text", value: " " }] : [node];
  });
}

function withPlainLinks(node: Content): Content[] {
  if (node.type === "image") return withPlainLinks({ type: "link", url: node.url, children: node.alt ? [{ type: "text", value: node.alt }] : [] });
  // Tables become fixed-width text.
  if (!("children" in node) || node.type === "table") return [node];
  // The adapter makes a heading bold only later, which would put the closing mark after an address again.
  if (node.type === "heading") {
    const children = node.children.flatMap(child => child.type === "strong" ? child.children : [child]);
    return withPlainLinks({ type: "paragraph", children: [{ type: "strong", children }] });
  }
  const children = spaced((node.children as Content[]).flatMap(withPlainLinks));
  if (node.type === "link") {
    const url = node.url.replace(/^mailto:/i, "");
    const label = plain(node).trim();
    // As HTML it stays as it is. As text, some of its characters would be escaped.
    const address: Content = { type: "html", value: url };
    return !label || [label, "http://" + label, "https://" + label].includes(url) ? [address] : [...children, SEPARATOR, address];
  }
  // WhatsApp would read the closing mark as a part of the address.
  const ending = ["strong", "emphasis", "delete"].includes(node.type) && isAddress(children.at(-1))
    ? children.splice(children.at(-2) === SEPARATOR ? -2 : -1) : [];
  // A space before the closing mark would turn it into plain text.
  const last = ending.length ? children.at(-1) : undefined;
  if (last?.type === "text" && last.value !== last.value.trimEnd()) {
    const value = last.value.trimEnd();
    children.splice(-1, 1, ...(value ? [{ ...last, value }] : []));
    ending.unshift({ type: "text", value: last.value.slice(value.length) });
  }
  return [...(children.length || !ending.length ? [{ ...node, children } as Content] : []), ...ending];
}

/** WhatsApp shows `[name](address)` and `<address>` as they are typed, but opens a plain address. A named link becomes "name: address". */
export function whatsappAst(markdown: string): Root {
  const ast = parseMarkdown(markdown);
  return { ...ast, children: (ast.children as Content[]).flatMap(withPlainLinks) as Root["children"] };
}
