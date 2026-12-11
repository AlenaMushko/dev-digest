import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import contextMessages from "../../../../../../../../../messages/en/context.json";
import { ModeToggle } from "./ModeToggle";

const wrap = (ui: React.ReactElement) =>
  render(
    <NextIntlClientProvider locale="en" messages={{ context: contextMessages }}>
      {ui}
    </NextIntlClientProvider>,
  );

describe("ModeToggle", () => {
  it("reflects the shown mode with aria-pressed and switches on click", () => {
    const onChange = vi.fn();
    wrap(<ModeToggle mode="preview" canEdit showNotEditable={false} onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Preview" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(onChange).toHaveBeenCalledWith("edit");
  });

  it("disables Edit and explains why when the document is not editable", () => {
    wrap(<ModeToggle mode="preview" canEdit={false} showNotEditable onChange={() => {}} />);
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAccessibleDescription(contextMessages.editor.notEditable);
  });
});
