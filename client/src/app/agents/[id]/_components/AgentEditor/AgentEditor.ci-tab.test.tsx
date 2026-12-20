import { describe, it, expect, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent } from "@testing-library/react";
import type { Agent } from "@devdigest/shared";
import { renderIntl } from "@/test/ci-fixtures";

vi.mock("@/lib/hooks/agents", () => ({
  useUpdateAgent: () => ({ mutate: vi.fn(), isPending: false, isSuccess: false, data: undefined }),
  useProviderModels: () => ({ data: [{ id: "gpt-4.1", provider: "openai" }] }),
  useAgentSkills: () => ({ data: [], isLoading: false, isError: false }),
  useSetAgentSkills: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/hooks/skills", () => ({ useSkills: () => ({ data: [], isLoading: false, isError: false }) }));
vi.mock("./_components/CiTab", () => ({ CiTab: ({ agentId }: { agentId: string }) => <div data-testid="ci-tab">ci tab for {agentId}</div> }));

import { AgentEditor } from "./AgentEditor";
import { VALID_TABS, TABS } from "./constants";

afterEach(cleanup);
const AGENT = { id: "ag1", name: "Security Reviewer", description: "d", provider: "openai", model: "gpt-4.1", system_prompt: "p", output_schema: null, strategy: "single-pass", ci_fail_on: "critical", repo_intel: true, skill_count: 0, enabled: true, version: 1 } as Agent;

describe("agent editor CI tab (AC-86)", () => {
  it("AC-86: ?tab=ci is a valid tab placed after Context", () => {
    expect(VALID_TABS).toContain("ci");
    expect(VALID_TABS.indexOf("ci")).toBe(VALID_TABS.indexOf("context") + 1);
    expect(TABS.at(-1)!.key).toBe("ci");
  });

  it("AC-86: the tab bar shows a CI tab after Context and selecting it reports ci", () => {
    const onTab = vi.fn();
    renderIntl(<AgentEditor agent={AGENT} tab="config" onTab={onTab} />);
    const labels = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(labels.indexOf("CI")).toBe(labels.indexOf("Context") + 1);
    fireEvent.click(screen.getByRole("tab", { name: "CI" }));
    expect(onTab).toHaveBeenCalledWith("ci");
  });

  it("AC-86: tab=ci renders the CI tab for this agent and hides the Config form", () => {
    renderIntl(<AgentEditor agent={AGENT} tab="ci" onTab={() => {}} />);
    expect(screen.getByTestId("ci-tab")).toHaveTextContent("ci tab for ag1");
    expect(screen.queryByText("Save agent")).toBeNull();
  });

  it("AC-86: the other tabs still render and do not show the CI tab", () => {
    renderIntl(<AgentEditor agent={AGENT} tab="config" onTab={() => {}} />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toContain("CI");
    expect(screen.queryByTestId("ci-tab")).toBeNull();
    expect(screen.getByText("Save agent")).toBeInTheDocument();
  });
});
