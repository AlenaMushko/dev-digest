import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import type { ContextAttachment, SpecFile } from "@devdigest/shared";
import { ContextDocList, type ContextDocListLabels } from "./ContextDocList";
import { buildRows, filterRows, movePath, togglePath } from "./helpers";

const LABELS: ContextDocListLabels = {
  filter: "Filter",
  emptyTitle: "Empty",
  emptyBody: "Nothing",
  loadError: "Load failed",
  tokens: (n) => `≈ ${n} tokens`,
  tokensPending: "≈ …",
  viaSkill: (s) => `via ${s}`,
  skipped: "skipped",
  reason: { not_found: "not found", too_large: "too large", unreadable: "unreadable" },
  detach: "Detach",
  showExcerpt: "Show excerpt",
  hideExcerpt: "Hide excerpt",
  tooLarge: "Too large",
  typeTag: { specs: "specs", docs: "docs", insights: "insights", other: "other" },
};

const doc = (path: string, tokens: number): SpecFile => ({ path, type: "docs", tokens, too_large: false, excerpt: `ex ${path}` });
const item = (path: string, patch: Partial<ContextAttachment> = {}): ContextAttachment => ({
  path,
  order: 0,
  origin: "agent",
  skill_id: null,
  status: "included",
  reason: null,
  tokens: 10,
  ...patch,
});

afterEach(cleanup);

describe("context-doc-list helpers", () => {
  it("buildRows puts attached rows first and dedupes a path, preferring the own entry", () => {
    const rows = buildRows(
      [doc("a.md", 1), doc("b.md", 2), doc("c.md", 3)],
      [item("c.md", { skill_id: "s", origin: "sk" }), item("c.md"), item("gone.md", { status: "skipped" })],
    );
    expect(rows.map((r) => r.path)).toEqual(["c.md", "gone.md", "a.md", "b.md"]);
    expect(rows[0]!.inherited).toBe(false);
    expect(rows[1]!.doc).toBeNull();
  });

  it("filterRows matches case-insensitively; togglePath / movePath are pure", () => {
    const rows = buildRows([doc("docs/A.md", 1), doc("x.md", 1)], []);
    expect(filterRows(rows, "DOCS").map((r) => r.path)).toEqual(["docs/A.md"]);
    expect(togglePath(["a"], "b")).toEqual(["a", "b"]);
    expect(togglePath(["a", "b"], "a")).toEqual(["b"]);
    expect(movePath(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
    expect(movePath(["a", "b"], "a", 5)).toEqual(["a", "b"]);
  });
});

describe("ContextDocList", () => {
  const handlers = () => ({ onRetry: vi.fn(), onToggle: vi.fn(), onDetach: vi.fn(), onMove: vi.fn(), onDrop: vi.fn() });

  it("renders the empty state and the error state with Retry", () => {
    const h = handlers();
    const { rerender } = render(<ContextDocList status="ready" rows={[]} labels={LABELS} {...h} />);
    expect(screen.getByText("Empty")).toBeInTheDocument();
    rerender(<ContextDocList status="error" rows={[]} labels={LABELS} {...h} />);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(h.onRetry).toHaveBeenCalledTimes(1);
  });

  it("toggles a row and reorders with Alt+ArrowDown only on own rows", () => {
    const h = handlers();
    const rows = buildRows([doc("a.md", 1), doc("b.md", 2)], [item("a.md"), item("b.md", { order: 1 })]);
    render(<ContextDocList status="ready" rows={rows} labels={LABELS} {...h} />);
    const box = screen.getByRole("checkbox", { name: /a\.md/ });
    fireEvent.click(box);
    expect(h.onToggle).toHaveBeenCalledWith("a.md");
    fireEvent.keyDown(box, { key: "ArrowDown", altKey: true });
    expect(h.onMove).toHaveBeenCalledWith("a.md", 1);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(h.onMove).toHaveBeenCalledTimes(1);
  });

  it("disables reorder while the filter is active", () => {
    const h = handlers();
    const rows = buildRows([doc("a.md", 1), doc("b.md", 2)], [item("a.md"), item("b.md", { order: 1 })]);
    render(<ContextDocList status="ready" rows={rows} labels={LABELS} {...h} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a" } });
    fireEvent.keyDown(screen.getByRole("checkbox", { name: /a\.md/ }), { key: "ArrowDown", altKey: true });
    expect(h.onMove).not.toHaveBeenCalled();
  });
});
