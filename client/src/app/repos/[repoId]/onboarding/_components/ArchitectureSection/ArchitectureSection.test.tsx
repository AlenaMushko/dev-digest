import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { OnboardingArchitectureSection } from "@devdigest/shared";
import onboarding from "../../../../../../../messages/en/onboarding.json";
import { ArchitectureSection } from "./ArchitectureSection";

vi.mock("mermaid", () => ({
  default: { initialize: vi.fn(), parse: vi.fn().mockResolvedValue(false), render: vi.fn() },
}));

const STATEMENT: OnboardingArchitectureSection["statements"][number] = {
  type: "structure",
  text: "Two top-level dirs: backend and fe.",
  evidence: ["dir:backend"],
};

function arch(over: Partial<OnboardingArchitectureSection>): OnboardingArchitectureSection {
  return { kind: "architecture", status: "ok", reason: null, body_md: "", statements: [], diagram: null, ...over };
}

function renderSection(section: OnboardingArchitectureSection) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ onboarding }}>
      <ArchitectureSection section={section} />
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
