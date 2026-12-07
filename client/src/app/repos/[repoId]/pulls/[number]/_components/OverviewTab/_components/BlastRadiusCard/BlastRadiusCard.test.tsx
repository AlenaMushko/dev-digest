import React from "react";
import { describe, it, expect, afterEach, vi, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { BlastRadius } from "@devdigest/shared";
import messages from "../../../../../../../../../../messages/en/blast.json";
import { BlastRadiusCard } from "./BlastRadiusCard";

const state: { data?: BlastRadius; isLoading: boolean; isError: boolean } = { isLoading: false, isError: false };
const reindexStart = vi.fn();
vi.mock("@/lib/hooks/repo-intel", () => ({ useReindexRepoIntel: () => ({ start: reindexStart, isRunning: false }) }));
vi.mock("@/lib/hooks/blast", () => ({ useBlastRadius: () => ({ ...state, refetch: vi.fn() }) }));

const ok: BlastRadius = {
  changed_symbols: [
    { name: "rateLimit", file: "src/middleware/ratelimit.ts", kind: "function" },
    { name: "bucketKey", file: "src/middleware/ratelimit.ts", kind: "function" },
  ],
  downstream: [
    {
      symbol: "rateLimit",
      callers: [
        { name: "publicRouter", file: "src/api/public/index.ts", line: 23 },
        { name: "app", file: "src/server.ts", line: 88 },
      ],
      callers_total: 2,
      endpoints_affected: ["GET /api/public/items"],
      crons_affected: ["reset-rate-buckets (hourly)"],
    },
  ],
  summary: "s",
  head_sha: "a1b2c3d4e5f6",
  index_sha: "f00dfeed1234",
  indexed_at: "2026-12-01T10:00:00Z",
  degraded: false,
  reason: null,
  stats: { symbols: 1, callers: 2, endpoints: 1, crons: 1 },
  truncated: false,
};

function renderCard() {
  return render(
    <NextIntlClientProvider locale="en" messages={{ blast: messages }}>
      <BlastRadiusCard repoId="r1" number={482} repoFullName="acme/payments-api" />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  reindexStart.mockClear();
  state.isLoading = false;
  state.isError = false;
});
afterEach(cleanup);

describe("BlastRadiusCard", () => {
  it("renders server stats, the tree, chips and GitHub links pinned to the index sha + line", () => {
    state.data = ok;
    renderCard();
    expect(screen.getByTestId("blast-stat-callers")).toHaveTextContent("2");
    expect(screen.getByText("rateLimit()")).toBeInTheDocument();
    expect(screen.getByText("GET /api/public/items")).toBeInTheDocument();
    expect(screen.getByText("reset-rate-buckets (hourly)")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /src\/server\.ts line 88/ });
    expect(link).toHaveAttribute("href", "https://github.com/acme/payments-api/blob/f00dfeed1234/src/server.ts#L88");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("collapses a symbol", () => {
    state.data = ok;
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: /rateLimit\(\)/ }));
    expect(screen.queryByText("src/server.ts:88")).not.toBeInTheDocument();
  });

  it("complete index, no callers → says so", () => {
    state.data = { ...ok, downstream: [], stats: { symbols: 0, callers: 0, endpoints: 0, crons: 0 } };
    renderCard();
    expect(screen.getByText(/no downstream callers found/)).toBeInTheDocument();
    expect(screen.queryByTestId("blast-degraded")).not.toBeInTheDocument();
  });

  it.each(["flag_off", "index_failed", "index_partial", "repo_too_large", "no_data"] as const)(
    "degraded %s → its own warning, never 'no callers'",
    (reason) => {
      state.data = { ...ok, downstream: [], degraded: true, reason };
      renderCard();
      expect(screen.getByTestId("blast-degraded")).toHaveAttribute("data-reason", reason);
      expect(screen.queryByText(/no downstream callers found/)).not.toBeInTheDocument();
    },
  );

  it("partial index with data shows the warning AND the tree", () => {
    state.data = { ...ok, degraded: true, reason: "index_partial" };
    renderCard();
    expect(screen.getByTestId("blast-degraded")).toBeInTheDocument();
    expect(screen.getByTestId("blast-tree")).toBeInTheDocument();
  });

  it("unknown index sha → plain text (no link) + note; unproven files → note", () => {
    state.data = { ...ok, index_sha: null, indexed_at: null, head_sha: null };
    renderCard();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("src/server.ts:88")).toBeInTheDocument();
    expect(screen.getByText(/GitHub links are disabled/)).toBeInTheDocument();
    expect(screen.getByText(/may not match the current PR revision/)).toBeInTheDocument();
  });

  it("capped callers show 'x of y'", () => {
    state.data = { ...ok, downstream: [{ ...ok.downstream[0]!, callers_total: 25 }], truncated: true };
    renderCard();
    expect(screen.getByText("Showing 2 of 25 callers")).toBeInTheDocument();
  });

  it("error state offers retry", () => {
    state.data = undefined;
    state.isError = true;
    renderCard();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("opens the graph as a full-screen dialog and closes it with Esc or ×", () => {
    state.data = ok;
    renderCard();
    expect(screen.getByTestId("blast-tree")).toBeInTheDocument();
    expect(screen.queryByTestId("blast-graph-overlay")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "graph" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByTestId("blast-graph")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "graph" }));
    fireEvent.click(screen.getByRole("button", { name: /close graph/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers Re-index when the index is complete but has no symbols / callers", () => {
    state.data = { ...ok, changed_symbols: [], downstream: [] };
    renderCard();
    expect(screen.getByRole("button", { name: /re-index/i })).toBeInTheDocument();
  });

  it("offers a manual Re-index only where it can help (partial/failed/no_data), never for flag_off", () => {
    state.data = { ...ok, degraded: true, reason: "index_partial" };
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Re-index" }));
    expect(reindexStart).toHaveBeenCalledTimes(1);
    cleanup();
    state.data = { ...ok, downstream: [], degraded: true, reason: "flag_off" };
    renderCard();
    expect(screen.queryByRole("button", { name: "Re-index" })).not.toBeInTheDocument();
  });
});
