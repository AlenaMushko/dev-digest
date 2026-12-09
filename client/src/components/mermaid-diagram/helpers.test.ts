import { describe, it, expect } from "vitest";
import { applyNodeStroke } from "./helpers";

function make(html: string): HTMLElement {
  const d = document.createElement("div");
  d.innerHTML = `<svg>${html}</svg>`;
  return d;
}

describe("applyNodeStroke", () => {
  it("strokes the matching node only, keeping n1 apart from n10", () => {
    const c = make('<g id="flowchart-n1-0"><rect/></g><g id="flowchart-n10-1"><rect/></g>');
    applyNodeStroke(c, { n1: "--ok" });
    expect(c.querySelector('g[id^="flowchart-n1-"] rect')?.getAttribute("style")).toMatch(/var\(--ok\)/);
    expect(c.querySelector('g[id^="flowchart-n10-"] rect')?.getAttribute("style") ?? "").toBe("");
  });
  it("ignores invalid ids and missing nodes", () => {
    const c = make('<g id="flowchart-n1-0"><rect/></g>');
    expect(() => applyNodeStroke(c, { 'n1"]': "--ok", n9: "--ok", x: "--ok" })).not.toThrow();
    expect(c.querySelector("rect")?.getAttribute("style") ?? "").toBe("");
  });
});
