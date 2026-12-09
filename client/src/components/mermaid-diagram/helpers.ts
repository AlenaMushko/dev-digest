const NODE_ID_RE = /^n\d+$/;
const SHAPE_SELECTOR = ":scope > rect, :scope > path, :scope > polygon, :scope > ellipse, :scope > circle";

/**
 * Sets the border (stroke) of flowchart nodes to a CSS variable.
 * Depends on Mermaid's `flowchart-n<i>-…` node ids and on the server guarantee that
 * `components[i].index` = node `n<index>` (spec AC-21): a Mermaid upgrade or a server
 * index change must re-check it. Missing nodes are skipped silently.
 */
export function applyNodeStroke(container: HTMLElement, nodeStroke: Record<string, string>): void {
  for (const [id, varName] of Object.entries(nodeStroke)) {
    if (!NODE_ID_RE.test(id)) continue;
    // The trailing "-" keeps n1 apart from n10.
    const node = container.querySelector(`g[id^="flowchart-${id}-"]`);
    const shape = node?.querySelector(SHAPE_SELECTOR);
    // setAttribute (not style.setProperty) so the `!important` priority survives serialization.
    if (shape) shape.setAttribute("style", `${shape.getAttribute("style") ?? ""}stroke: var(${varName}) !important;`);
  }
}
