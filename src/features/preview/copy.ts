/**
 * Builds clipboard data for a selection in the rendered preview.
 *
 * A range's contents lose the elements that enclose the whole selection: list
 * items selected together come out without their `<ul>`, and the webview's
 * own copy is not reliable about restoring it. Rich-text targets then paste
 * plain lines. This rebuilds the enclosing structure for `text/html` and
 * writes Markdown-style list markers into `text/plain`.
 */
export function previewClipboard(selection: Selection, root: Element) {
  if (!selection.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;

  let content: Node = range.cloneContents();
  let insideItem = false;
  for (
    let node: Node | null = range.commonAncestorContainer;
    node && node !== root;
    node = node.parentNode
  ) {
    if (!(node instanceof Element)) continue;
    // Words picked from one list item paste as words, not as a new bullet.
    if (node.tagName === "LI") insideItem = true;
    if (insideItem && /^(LI|UL|OL)$/.test(node.tagName)) continue;
    const wrapper = node.cloneNode(false);
    wrapper.appendChild(content);
    content = wrapper;
  }
  const container = document.createElement("div");
  container.appendChild(content);
  container.querySelectorAll("button").forEach((button) => button.remove());
  return {
    html: container.innerHTML,
    text: plainText(container)
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  };
}

const blockTags = /^(P|H[1-6]|PRE|BLOCKQUOTE|TABLE|TR|HR|DIV|UL|OL)$/;

function plainText(node: Node, depth = 0): string {
  if (node.nodeType === Node.TEXT_NODE)
    // Skip the line breaks between list items; their markers supply them.
    return /^(UL|OL)$/.test(node.parentElement?.tagName ?? "")
      ? ""
      : (node.textContent ?? "");
  if (!(node instanceof Element)) return "";
  if (node instanceof HTMLInputElement && node.type === "checkbox")
    return node.checked ? "[x] " : "[ ] ";
  if (node.tagName === "BR") return "\n";
  const list = /^(UL|OL)$/.test(node.tagName);
  const inner = [...node.childNodes]
    .map((child) => plainText(child, list ? depth + 1 : depth))
    .join("");
  if (node.tagName === "LI") {
    const parent = node.parentElement;
    const marker =
      parent?.tagName === "OL"
        ? `${(Number(parent.getAttribute("start")) || 1) + [...parent.children].indexOf(node)}. `
        : "- ";
    const indent = "  ".repeat(Math.max(depth - 1, 0));
    return `${indent}${marker}${inner.trim().replace(/\n{2,}/g, "\n")}\n`;
  }
  if (node.tagName === "TD" || node.tagName === "TH") return `${inner}\t`;
  if (list && depth > 0) return `\n${inner}`;
  return blockTags.test(node.tagName) ? `\n${inner}\n` : inner;
}
