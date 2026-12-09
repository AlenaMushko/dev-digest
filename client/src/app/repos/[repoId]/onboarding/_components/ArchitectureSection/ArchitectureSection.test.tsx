import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { OnboardingArchitectureSection, OnboardingPathItem } from "@devdigest/shared";
import onboarding from "../../../../../../../messages/en/onboarding.json";
import { ArchitectureSection } from "./ArchitectureSection";

const SVG = `<svg><g class="node" id="flowchart-n0-1"><rect/><text>backend</text></g><g class="node" id="flowchart-n1-2"><rect/><text>fe</text></g></svg>`;
vi.mock("mermaid", () => ({
  default: { initialize: vi.fn(), parse: vi.fn().mockResolvedValue(true), render: vi.fn().mockResolvedValue({ svg: SVG }) },
}));

const STATEMENT: OnboardingArchitectureSection["statements"][number] = {
  type: "structure",
  text: "Two top-level dirs: backend and fe.",
  evidence: ["dir:backend"],
};

function arch(over: Partial<OnboardingArchitectureSection>): OnboardingArchitectureSection {
  return { kind: "architecture", status: "ok", reason: null, body_md: "", statements: [], diagram: null, ...over };
}

function renderSection(section: OnboardingArchitectureSection, paths: OnboardingPathItem[] = []) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ onboarding }}>
      <ArchitectureSection section={section} paths={paths} />
    </NextIntlClientProvider>,
  );
}

describe("ArchitectureSection statements", () => {
  it("shows a statement once when the server already put it into body_md", () => {
    renderSection(arch({ body_md: `- ${STATEMENT.text}`, statements: [STATEMENT] }));
    expect(screen.getAllByText(STATEMENT.text)).toHaveLength(1);
  });

  it("still lists a statement that body_md does not contain", () => {
    renderSection(arch({ body_md: "Summary only.", statements: [STATEMENT] }));
    expect(screen.getAllByText(STATEMENT.text)).toHaveLength(1);
  });
});

describe("ArchitectureSection directory panel", () => {
  const paths: OnboardingPathItem[] = [
    { id: "file:backend/src/main.ts", path: "backend/src/main.ts", explanation: "App bootstrap" },
    { id: "file:fe/src/App.tsx", path: "fe/src/App.tsx", explanation: null },
  ];

  it("opens the clicked node's key files and related statements, and closes again", async () => {
    const { container } = renderSection(
      arch({ body_md: "Summary.", statements: [STATEMENT], diagram: "flowchart TD\n  n0[backend]\n  n1[fe]" }),
      paths,
    );
    await waitFor(() => expect(container.querySelector("g.node")).not.toBeNull());
    fireEvent.click(container.querySelector("#flowchart-n0-1 rect")!);
    const panel = await screen.findByRole("region", { name: "backend" });
    expect(panel.textContent).toContain("backend/src/main.ts");
    expect(panel.textContent).toContain("App bootstrap");
    expect(panel.textContent).not.toContain("fe/src/App.tsx");
    fireEvent.click(screen.getByRole("button", { name: onboarding.dirPanel.close }));
    expect(screen.queryByRole("region", { name: "backend" })).toBeNull();
  });
});
