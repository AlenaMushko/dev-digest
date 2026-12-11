import { describe, it, expect, afterEach } from "vitest";
import React from "react";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { RunTrace } from "@devdigest/shared";
import runsMessages from "../../../../../../../../../../messages/en/runs.json";
import contextMessages from "../../../../../../../../../../messages/en/context.json";

import { TraceBody } from "./TraceBody";

const LABEL = "Project Context — Attached Specs";

const BASE: RunTrace = {
  config: { agent: "Security", version: "1", provider: "openai", model: "gpt-4.1", pr: 482, source: "local" },
  stats: { duration_ms: 8200, tokens_in: 12000, tokens_out: 1500, findings: 2, grounding: "2/2 passed" },
  prompt_assembly: {
    system: "You are a reviewer.",
    repo_map: "repo map text",
    callers: "callers text",
    specs: null,
    user: "Review PR #482",
  },
  tool_calls: [],
  raw_output: "{}",
  memory_pulled: [],
  specs_read: [],
  log: [],
};

const WITH_SNAPSHOT: RunTrace = {
  ...BASE,
  specs_read: ["docs/architecture.md"],
  project_context: {
    documents: [
      { path: "docs/architecture.md", origin: "agent", status: "included", reason: null, tokens: 120, text: "arch text" },
      { path: "docs/gone.md", origin: "agent", status: "skipped", reason: "not_found", tokens: null, text: null },
    ],
    total_tokens: 120,
  },
};

function renderBody(trace: RunTrace) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ runs: runsMessages, context: contextMessages }}>
      <div data-theme="dark">
        <TraceBody trace={trace} findings={[]} />
      </div>
    </NextIntlClientProvider>,
  );
}
const openPrompt = () => fireEvent.click(got(screen.queryByText("Prompt assembly")));

/** Presence helpers that fail with a plain assertion (not a Testing Library lookup error). */
const got = <T extends HTMLElement>(el: T | null): T => {
  expect(el).not.toBeNull();
  return el as T;
};
const gotAll = <T extends HTMLElement>(els: T[]): T[] => {
  expect(els.length).toBeGreaterThan(0);
  return els;
};

afterEach(cleanup);

describe("TraceBody project context", () => {
  it("AC-33 the Specs read row lists included paths with ≈ tokens and skipped documents with their reason", () => {
    renderBody(WITH_SNAPSHOT);
    expect(got(screen.queryByText(/docs\/architecture\.md/))).toBeInTheDocument();
    expect(got(screen.queryByText(/≈ 120/))).toBeInTheDocument();
    expect(got(screen.queryByText(/docs\/gone\.md/))).toBeInTheDocument();
    expect(got(screen.queryByText(/not.?found/i))).toBeInTheDocument();
    // skipped documents use the warning style; included ones do not
    expect(got(screen.queryByText(/docs\/gone\.md/))).toHaveStyle({ color: "var(--warn)" });
    expect(got(screen.queryByText(/docs\/architecture\.md/))).not.toHaveStyle({ color: "var(--warn)" });
  });

  it("AC-34 the block sits after Repo skeleton and before Callers, once, with an untrusted badge", () => {
    renderBody({ ...WITH_SNAPSHOT, prompt_assembly: { ...WITH_SNAPSHOT.prompt_assembly, specs: "legacy specs text" } });
    openPrompt();
    const repo = got(screen.queryByText(/^Repo skeleton/));
    const block = got(screen.queryByText(LABEL)); // exactly one: the legacy prompt_assembly.specs block is replaced
    const callers = got(screen.queryByText(/^Callers of changed symbols/));
    expect(repo.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.compareDocumentPosition(callers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(got(screen.queryByText("untrusted"))).toBeInTheDocument();
  });

  it.each([
    ["project_context absent", {} as Partial<RunTrace>],
    ["project_context null", { project_context: null } as Partial<RunTrace>],
  ])("AC-38 EC-19 a trace without a snapshot (%s) shows Specs read: none and no project-context block", (_n, patch) => {
    renderBody({
      ...BASE,
      prompt_assembly: { ...BASE.prompt_assembly, specs: "legacy specs text" },
      ...patch,
    });
    expect(got(screen.queryByText("none"))).toBeInTheDocument();
    openPrompt();
    expect(screen.queryByText(LABEL)).toBeNull();
    expect(screen.queryByText(/project context/i)).toBeNull();
  });
});
