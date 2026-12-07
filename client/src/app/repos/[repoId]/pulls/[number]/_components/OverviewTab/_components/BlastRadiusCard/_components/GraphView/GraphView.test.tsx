import React from "react";
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { BlastRadius } from "@devdigest/shared";
import messages from "../../../../../../../../../../../../messages/en/blast.json";
import { GraphView } from "./GraphView";
import { GRAPH, edgePath, layoutGraph, shorten } from "./helpers";

type Down = BlastRadius["downstream"];
const d = (symbol: string, callers: [string, string, number][], endpoints: string[] = [], crons: string[] = []): Down[number] => ({
  symbol,
  callers: callers.map(([name, file, line]) => ({ name, file, line })),
  callers_total: callers.length,
  endpoints_affected: endpoints,
  crons_affected: crons,
});

describe("layoutGraph", () => {
  const down: Down = [
    d("rateLimit", [["router", "src/a.ts", 1], ["app", "src/b.ts", 2]], ["GET /x", "POST /y"], ["nightly"]),
    d("bucketKey", [["router", "src/a.ts", 5]], ["GET /x"]),
  ];

  it("callers → symbol → targets; distinct nodes; edges only between existing nodes", () => {
    const g = layoutGraph(down);
    const kinds = (k: string) => g.nodes.filter((n) => n.kind === k).length;
    expect(kinds("caller")).toBe(2); // `router` reached both symbols but is ONE node
    expect(kinds("symbol")).toBe(2);
    expect(kinds("endpoint")).toBe(2); // GET /x shared
    expect(kinds("cron")).toBe(1);
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
    expect(g.edges.filter((e) => e.kind === "call")).toHaveLength(3);
    expect(g.edges.filter((e) => e.kind === "impact")).toHaveLength(4); // rateLimit→3 targets, bucketKey→1
  });

  it("is deterministic", () => {
    expect(layoutGraph(down)).toEqual(layoutGraph(down));
  });

  it("caps callers and targets and reports what is hidden", () => {
    const many = d("s", Array.from({ length: GRAPH.maxCallers + 5 }, (_, i) => [`c${i}`, `src/f${i}.ts`, i] as [string, string, number]),
      Array.from({ length: GRAPH.maxTargets + 3 }, (_, i) => `GET /e${i}`));
    const g = layoutGraph([many]);
    expect(g.nodes.filter((n) => n.kind === "caller")).toHaveLength(GRAPH.maxCallers);
    expect(g.hiddenCallers).toBe(5);
    expect(g.hiddenTargets).toBe(3);
    expect(g.nodes.filter((n) => n.kind === "more")).toHaveLength(2);
    expect(g.height).toBeGreaterThan(0);
  });

  it("shorten keeps the tail (file names matter) and edgePath is a bezier between node sides", () => {
    expect(shorten("a".repeat(40))).toHaveLength(GRAPH.maxChars);
    expect(shorten("a".repeat(40)).startsWith("…")).toBe(true);
    const g = layoutGraph(down);
    expect(edgePath(g.nodes[0]!, g.nodes.find((n) => n.kind === "symbol")!)).toMatch(/^M [\d.]+ [\d.]+ C /);
  });
});

describe("GraphView", () => {
  afterEach(cleanup);
  const renderIt = (down: Down) =>
    render(
      <NextIntlClientProvider locale="en" messages={{ blast: messages }}>
        <GraphView downstream={down} />
      </NextIntlClientProvider>,
    );

  it("exposes an accessible name, full-text titles and a text alternative of every connection", () => {
    renderIt([d("rateLimit", [["publicRouter", "src/api/public/index.ts", 23]], ["GET /api/public/items"])]);
    expect(screen.getByRole("img", { name: "Blast radius graph" })).toBeInTheDocument();
    expect(screen.getByText("publicRouter — src/api/public/index.ts:23", { selector: "title" })).toBeInTheDocument();
    expect(screen.getByText(/publicRouter — src\/api\/public\/index\.ts:23 calls rateLimit\(\)/)).toBeInTheDocument();
    expect(screen.getByText(/rateLimit\(\) affects GET \/api\/public\/items/)).toBeInTheDocument();
  });

  it("empty downstream → the empty text, no svg", () => {
    renderIt([]);
    expect(screen.getByText("No downstream callers to graph.")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});
