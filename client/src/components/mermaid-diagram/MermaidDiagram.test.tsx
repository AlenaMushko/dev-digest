import { describe, it, expect, vi } from "vitest";
import { render, waitFor, fireEvent } from "@testing-library/react";
import { MermaidDiagram } from "./MermaidDiagram";

const SVG = `<svg>
  <g class="node" id="flowchart-n0-1"><rect/></g>
  <g class="node" id="flowchart-n1-2"><rect/></g>
  <g class="node" id="flowchart-n2-3"><rect/></g>
  <path class="flowchart-link LS-n0 LE-n1"/>
</svg>`;

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn().mockResolvedValue(true),
    render: vi.fn().mockResolvedValue({ svg: SVG }),
  },
}));

const CHART = "flowchart TD\n  n0[a]\n  n1[b]\n  n2[c]\n  n0 --> n1";

describe("MermaidDiagram interactive", () => {
  it("highlights a hovered node with its edge and neighbour, dims the rest, and clears on leave", async () => {
    const { container } = render(<MermaidDiagram chart={CHART} interactive />);
    await waitFor(() => expect(container.querySelector("g.node")).not.toBeNull());
    const root = container.querySelector(".dd-mermaid-interactive") as HTMLElement;

    fireEvent.mouseOver(container.querySelector("#flowchart-n0-1 rect")!);
    expect(root.classList.contains("dd-active")).toBe(true);
    expect(container.querySelector("#flowchart-n0-1")!.classList.contains("dd-hl")).toBe(true);
    expect(container.querySelector("#flowchart-n1-2")!.classList.contains("dd-hl")).toBe(true);
    expect(container.querySelector("path.flowchart-link")!.classList.contains("dd-hl")).toBe(true);
    expect(container.querySelector("#flowchart-n2-3")!.classList.contains("dd-hl")).toBe(false);

    fireEvent.mouseLeave(root);
    expect(root.classList.contains("dd-active")).toBe(false);
    expect(container.querySelector(".dd-hl")).toBeNull();
  });

  it("is inert when not interactive", async () => {
    const { container } = render(<MermaidDiagram chart={CHART} />);
    await waitFor(() => expect(container.querySelector("g.node")).not.toBeNull());
    fireEvent.mouseOver(container.querySelector("#flowchart-n0-1 rect")!);
    expect(container.querySelector(".dd-hl")).toBeNull();
  });
});
