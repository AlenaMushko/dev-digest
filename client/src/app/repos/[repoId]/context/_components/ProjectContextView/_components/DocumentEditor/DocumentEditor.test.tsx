import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import contextMessages from "../../../../../../../../../messages/en/context.json";
import { DocumentEditor } from "./DocumentEditor";

vi.mock("@/lib/repo-context", () => ({
  useActiveRepo: () => ({ activeRepo: { full_name: "acme/api" } }),
}));

type Editor = React.ComponentProps<typeof DocumentEditor>["editor"];
const base = {
  draft: "hi",
  loadedText: "hi",
  conflict: false,
  isTooLarge: false,
  bytes: 2,
  canSave: true,
  isSaving: false,
  change: vi.fn(),
  save: vi.fn(),
  cancel: vi.fn(),
  reloadLatest: vi.fn(),
  copyDraft: vi.fn(),
  handleEditorKeyDown: vi.fn(),
} as unknown as Editor;

const renderEditor = (over: Partial<Editor> = {}) =>
  render(
    <NextIntlClientProvider locale="en" messages={{ context: contextMessages }}>
      <DocumentEditor path="docs/a.md" editor={{ ...base, ...over }} />
    </NextIntlClientProvider>,
  );

describe("DocumentEditor", () => {
  it("shows the notice, a named textarea and wires Save / Cancel", () => {
    renderEditor();
    expect(screen.getByText(/acme\/api/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Edit docs/a.md" })).toHaveValue("hi");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(base.save).toHaveBeenCalled();
    expect(base.cancel).toHaveBeenCalled();
  });

  it("shows the size message and disabled Save when too large, and the conflict banner", () => {
    renderEditor({ isTooLarge: true, canSave: false, bytes: 70000, conflict: true });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByText(/Too large/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload latest" })).toBeInTheDocument();
  });
});
