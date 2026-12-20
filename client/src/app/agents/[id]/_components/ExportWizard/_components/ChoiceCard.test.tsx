import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ChoiceCard } from "./ChoiceCard";

afterEach(cleanup);

describe("ChoiceCard keyboard and disabled behaviour (NFR-8; AC-2, AC-3, AC-32)", () => {
  it("AC-32: Enter and Space select an enabled card, other keys do not", () => {
    const onSelect = vi.fn();
    render(<ChoiceCard checked={false} title="Open a PR" onSelect={onSelect} />);
    const card = screen.getByRole("radio", { name: "Open a PR" });
    fireEvent.keyDown(card, { key: "Enter" });
    fireEvent.keyDown(card, { key: " " });
    fireEvent.keyDown(card, { key: "a" });
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it("AC-2: a disabled card ignores click, Enter and Space, stays focusable and shows its reason", () => {
    const onSelect = vi.fn();
    render(<ChoiceCard checked={false} disabled title="Jenkins" reason="Coming soon" onSelect={onSelect} />);
    const card = screen.getByRole("radio", { name: "Jenkins" });
    fireEvent.click(card);
    fireEvent.keyDown(card, { key: "Enter" });
    fireEvent.keyDown(card, { key: " " });
    expect(onSelect).not.toHaveBeenCalled();
    expect(card).toHaveAttribute("aria-disabled", "true");
    expect(card).toHaveAccessibleDescription("Coming soon");
    expect(card.getAttribute("tabindex")).toBe("0");
  });

  it("AC-3: the checked state is exposed as aria-checked", () => {
    render(<ChoiceCard checked title="acme/widgets" onSelect={() => {}} />);
    expect(screen.getByRole("radio", { name: "acme/widgets" })).toBeChecked();
  });
});
