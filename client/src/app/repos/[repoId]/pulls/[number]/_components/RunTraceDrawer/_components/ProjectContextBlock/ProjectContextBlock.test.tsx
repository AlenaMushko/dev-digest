import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import React from "react";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ProjectContextSnapshot } from "@devdigest/shared";
import runsMessages from "../../../../../../../../../../messages/en/runs.json";
import contextMessages from "../../../../../../../../../../messages/en/context.json";

import { ProjectContextBlock } from "./ProjectContextBlock";

const LABEL = "Project Context — Attached Specs";
const ARCH_TEXT = "# Architecture\nModules must not import db directly.";
const API_TEXT = "Public API is versioned.";

const SNAP: ProjectContextSnapshot = {
  documents: [
    { path: "docs/architecture.md", origin: "agent", status: "included", reason: null, tokens: 120, text: ARCH_TEXT },
    { path: "specs/public-api.md", origin: "api-rules", status: "included", reason: null, tokens: 80, text: API_TEXT },
    { path: "docs/gone.md", origin: "agent", status: "skipped", reason: "not_found", tokens: null, text: null },
  ],
  total_tokens: 200,
};
const NONE_INCLUDED: ProjectContextSnapshot = {
  documents: [{ path: "docs/gone.md", origin: "agent", status: "skipped", reason: "too_large", tokens: null, text: null }],
  total_tokens: 0,
};

const writeText = vi.fn(async (_t: string) => {});

function renderBlock(snapshot: ProjectContextSnapshot) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ runs: runsMessages, context: contextMessages }}>
      <div data-theme="dark">
        <ProjectContextBlock snapshot={snapshot} />
      </div>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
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

describe("ProjectContextBlock", () => {
  it("AC-34 is labelled exactly 'Project Context — Attached Specs' with a separate untrusted badge, Copy and expand", () => {
    renderBlock(SNAP);
    const label = got(screen.queryByText(LABEL));
    const badge = got(screen.queryByText("untrusted"));
    expect(badge).not.toBe(label);
    expect(label.textContent).not.toContain("untrusted");
    expect(got(screen.queryByRole("button", { name: "Copy" }))).toBeInTheDocument();
    expect(got(screen.queryByRole("button", { name: "Open fullscreen" }))).toBeInTheDocument();
  });

  it("AC-35 expand opens a modal with the title, a search field and each included document's path, tokens and text in order; search filters", () => {
    renderBlock(SNAP);
    fireEvent.click(got(screen.queryByRole("button", { name: "Open fullscreen" })));
    expect(got(screen.queryByText(`${LABEL} (untrusted)`))).toBeInTheDocument();
    const search = got(screen.queryByPlaceholderText("Search in this block…"));
    const text = document.body.textContent ?? "";
    expect(text).toContain("docs/architecture.md");
    expect(text).toContain("≈ 120");
    expect(text).toContain("specs/public-api.md");
    expect(text).toContain("≈ 80");
    expect(text.indexOf("Modules must not import db directly.")).toBeGreaterThan(-1);
    expect(text.indexOf("Modules must not import db directly.")).toBeLessThan(text.indexOf(API_TEXT));
    fireEvent.change(search, { target: { value: "versioned" } });
    const filtered = document.body.textContent ?? "";
    expect(filtered).toContain(API_TEXT);
    expect(filtered).not.toContain("Modules must not import db directly.");
  });

  it("AC-36 Copy on the block copies the included snapshot texts joined in prompt order", () => {
    renderBlock(SNAP);
    fireEvent.click(got(screen.queryByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith(`${ARCH_TEXT}\n\n${API_TEXT}`);
  });

  it("AC-36 Copy in the modal copies the same joined text", () => {
    renderBlock(SNAP);
    fireEvent.click(got(screen.queryByRole("button", { name: "Open fullscreen" })));
    const copies = gotAll(screen.queryAllByRole("button", { name: "Copy" }));
    fireEvent.click(copies[copies.length - 1]!);
    expect(writeText).toHaveBeenCalledWith(`${ARCH_TEXT}\n\n${API_TEXT}`);
  });

  it("AC-36 with no included document the block shows 'No documents attached' and lists the skipped document with its reason", () => {
    renderBlock(NONE_INCLUDED);
    expect(got(screen.queryByText("No documents attached"))).toBeInTheDocument();
    expect(got(screen.queryByText(/docs\/gone\.md/))).toBeInTheDocument();
    expect(got(screen.queryByText(/too.?large/i))).toBeInTheDocument();
  });
});
