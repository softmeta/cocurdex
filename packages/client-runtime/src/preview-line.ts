/** Markdown as one line of plain text, for rows too small to render it. */
export function previewLine(markdown: string) {
  return markdown
    .replace(/[`*_>#~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
