import { describe, it, expect, afterEach } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { renderWithIntl } from "@/test/render-intl";
import { MetricTrendChart } from "./MetricTrendChart";

const pt = (i: number, over: Record<string, unknown> = {}) => ({
  run_id: `r${i}`, ran_at: `2026-12-0${i}T09:00:00Z`, agent_version: i, recall: 0.8, precision: 0.9, grounding_pass_rate: 0.95, ...over,
});
afterEach(cleanup);

describe("MetricTrendChart", () => {
  it("renders a legend, a percentage scale and a version label per run", () => {
    renderWithIntl(<MetricTrendChart points={[pt(1), pt(2), pt(3)] as never} />);
    const legend = within(screen.getByRole("list", { name: /legend/i }));
    expect(legend.getByText("Recall")).toBeTruthy();
    expect(legend.getByText("Precision")).toBeTruthy();
    expect(legend.getByText("Grounding pass rate")).toBeTruthy();
    for (const s of ["0%", "50%", "100%", "v1", "v2", "v3"]) expect(screen.getByText(s)).toBeTruthy();
  });

  it("draws one line per metric in its own colour", () => {
    const { container } = renderWithIntl(<MetricTrendChart points={[pt(1), pt(2)] as never} />);
    const stroke = (k: string) => container.querySelector(`g[data-metric="${k}"]`)?.getAttribute("stroke");
    expect(stroke("recall")).toBe("var(--accent)");
    expect(stroke("precision")).toBe("var(--ok)");
    expect(stroke("grounding_pass_rate")).toBe("var(--warn)");
    expect(container.querySelectorAll("path")).toHaveLength(3);
  });

  it("breaks the line at a missing value instead of plotting 0", () => {
    const { container } = renderWithIntl(
      <MetricTrendChart points={[pt(1), pt(2, { recall: null }), pt(3)] as never} />,
    );
    // recall has two isolated points → dots only, no path; the other metrics keep theirs
    expect(container.querySelector('g[data-metric="recall"] path')).toBeNull();
    expect(container.querySelectorAll('g[data-metric="recall"] circle')).toHaveLength(2);
    expect(container.querySelectorAll("path")).toHaveLength(2);
  });

  it("shows a single run as dots plus a hint, without lines", () => {
    const { container } = renderWithIntl(<MetricTrendChart points={[pt(1)] as never} />);
    expect(container.querySelectorAll("path")).toHaveLength(0);
    expect(container.querySelectorAll("circle")).toHaveLength(3);
    expect(screen.getByText(/after two completed runs/i)).toBeTruthy();
  });

  it("keeps all three dots visible when metrics coincide", () => {
    const { container } = renderWithIntl(
      <MetricTrendChart points={[pt(1, { recall: 1, precision: 1, grounding_pass_rate: 1 }), pt(2, { recall: 1, precision: 1, grounding_pass_rate: 1 })] as never} />,
    );
    const radii = ["recall", "precision", "grounding_pass_rate"].map((k) => container.querySelector(`g[data-metric="${k}"] circle`)?.getAttribute("r"));
    expect(new Set(radii).size).toBe(3);
  });
});
