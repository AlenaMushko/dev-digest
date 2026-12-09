import React from "react";
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

const state = vi.hoisted(() => ({ notFound: false, activeId: "r1" }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("@/components/app-shell", () => ({
  AppShell: ({ crumb, children }: { crumb: { label: string; mono?: boolean }[]; children: React.ReactNode }) => (
    <div data-testid="shell" data-crumb={JSON.stringify(crumb)}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/repo-not-found", () => ({ RepoNotFound: () => <p>repo-not-found</p> }));
vi.mock("@/lib/repo-context", () => ({
  useActiveRepo: () => ({ activeRepo: { id: state.activeId, full_name: "acme/api" } }),
  useRepoNotFound: () => state.notFound,
}));
vi.mock("../ProjectContextView", () => ({
  ProjectContextView: ({ repoId }: { repoId: string }) => <p>view:{repoId}</p>,
}));

import { ProjectContextScreen } from "./ProjectContextScreen";

afterEach(() => {
  cleanup();
  state.notFound = false;
  state.activeId = "r1";
});

describe("ProjectContextScreen", () => {
  it("wraps the view in the shell with repo + title crumb", () => {
    render(<ProjectContextScreen repoId="r1" />);
    expect(screen.getByText("view:r1")).toBeTruthy();
    expect(JSON.parse(screen.getByTestId("shell").dataset.crumb!)).toEqual([
      { label: "acme/api", mono: true },
      { label: "title" },
    ]);
  });

  it("falls back to the id when the active repo differs", () => {
    state.activeId = "other";
    render(<ProjectContextScreen repoId="r1" />);
    expect(JSON.parse(screen.getByTestId("shell").dataset.crumb!)[0].label).toBe("r1");
  });

  it("shows RepoNotFound inside the shell for an unknown repo", () => {
    state.notFound = true;
    render(<ProjectContextScreen repoId="r1" />);
    expect(screen.getByText("repo-not-found")).toBeTruthy();
    expect(screen.queryByText("view:r1")).toBeNull();
  });
});
