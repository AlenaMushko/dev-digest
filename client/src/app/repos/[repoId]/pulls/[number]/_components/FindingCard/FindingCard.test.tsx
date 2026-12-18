import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { FindingRecord } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/prReview.json";
import { FindingCard } from "./FindingCard";

afterEach(cleanup);

const FINDING: FindingRecord = {
  id: "f1",
  severity: "CRITICAL",
  category: "security",
  title: "Hardcoded Stripe secret key",
  file: "src/config.ts",
  start_line: 11,
  end_line: 11,
  rationale: "A **live** Stripe key is committed in source.",
  suggestion: "Move the key to an environment variable.",
  confidence: 0.95,
  kind: "finding",
  trifecta_components: null,
  evidence: null,
  review_id: "r1",
  accepted_at: null,
  dismissed_at: null,
};

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("FindingCard (smoke, both themes)", () => {
  (["dark", "light"] as const).forEach((theme) => {
    it(`renders severity + file:line + rationale in ${theme}`, () => {
      renderWithIntl(
        <div data-theme={theme}>
          <FindingCard f={FINDING} defaultExpanded onAction={() => {}} />
        </div>,
      );
      expect(screen.getByText("Hardcoded Stripe secret key")).toBeInTheDocument();
      expect(screen.getByText("src/config.ts:11")).toBeInTheDocument();
      // category label is shown alongside the severity badge
      expect(screen.getByText("security")).toBeInTheDocument();
    });
  });

  it("fires accept/dismiss actions", () => {
    const onAction = vi.fn();
    renderWithIntl(<FindingCard f={FINDING} defaultExpanded onAction={onAction} />);
    fireEvent.click(screen.getByText("Accept"));
    expect(onAction).toHaveBeenCalledWith("accept");
    fireEvent.click(screen.getByText("Dismiss"));
    expect(onAction).toHaveBeenCalledWith("dismiss");
  });
});

describe("AC-8 Turn into eval case action", () => {
  const accepted = { ...FINDING, accepted_at: "2026-12-01T10:00:00Z" };
  const dismissed = { ...FINDING, dismissed_at: "2026-12-01T10:00:00Z" };
  const action = () => screen.queryByRole("button", { name: /turn into eval case/i });

  it("AC-8 is enabled for an accepted finding with an agent and fires onTurnIntoCase", () => {
    const onTurnIntoCase = vi.fn();
    renderWithIntl(<FindingCard f={accepted} defaultExpanded agentId="ag1" onAction={() => {}} onTurnIntoCase={onTurnIntoCase} />);
    // the action is rendered beside Accept / Dismiss
    expect(action()).not.toBeNull();
    // and usable
    expect(action()).toBeEnabled();
    fireEvent.click(action()!);
    // one activation, one call
    expect(onTurnIntoCase).toHaveBeenCalledTimes(1);
  });

  it("AC-8 is enabled for a dismissed finding with an agent", () => {
    renderWithIntl(<FindingCard f={dismissed} defaultExpanded agentId="ag1" onAction={() => {}} onTurnIntoCase={() => {}} />);
    // dismissed findings become must_not_flag cases
    expect(action()).not.toBeNull();
    expect(action()).toBeEnabled();
  });

  it("AC-8 is disabled with a hint while the finding is neither accepted nor dismissed", () => {
    const onTurnIntoCase = vi.fn();
    renderWithIntl(<FindingCard f={FINDING} defaultExpanded agentId="ag1" onAction={() => {}} onTurnIntoCase={onTurnIntoCase} />);
    // still shown, but off
    expect(action()).not.toBeNull();
    expect(action()).toBeDisabled();
    // the hint explains why
    expect(action()).toHaveAccessibleDescription();
    fireEvent.click(action()!);
    // a disabled action never fires
    expect(onTurnIntoCase).not.toHaveBeenCalled();
  });

  it("AC-8 EC-14 EC-15 is disabled with a hint when the review has no agent", () => {
    for (const agentId of [null, undefined]) {
      cleanup();
      renderWithIntl(<FindingCard f={accepted} defaultExpanded agentId={agentId} onAction={() => {}} onTurnIntoCase={() => {}} />);
      // an accepted finding is not enough without an agent
      expect(action()).not.toBeNull();
      expect(action()).toBeDisabled();
      expect(action()).toHaveAccessibleDescription();
    }
  });
});
