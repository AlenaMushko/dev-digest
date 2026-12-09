import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { OnboardingArchitectureSection, OnboardingComponent } from "@devdigest/shared";
import onboarding from "../../../../../../../messages/en/onboarding.json";
import { ArchitectureSection } from "./ArchitectureSection";

const DIAGRAM = "flowchart LR\n  n0[Nginx]\n  n1[React]\n  n2[Fastify]\n  n3[Postgres]";

// Deterministic Mermaid: parse is valid; render returns node groups shaped like real Mermaid ids.
const SVG =
  '<svg>' +
  '<g id="flowchart-n0-0"><rect/></g>' +
  '<g id="flowchart-n1-1"><rect/></g>' +
  '<g id="flowchart-n2-2"><rect/></g>' +
  '<g id="flowchart-n3-3"><path/></g>' +
  "</svg>";

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    parse: vi.fn().mockResolvedValue(true),
    render: vi.fn().mockResolvedValue({ svg: SVG }),
  },
}));

const COMPONENTS: OnboardingComponent[] = [
  { index: 0, kind: "proxy", name: "Nginx", version: "1.27", evidence: ["file:nginx.conf"] },
  { index: 1, kind: "client", name: "React", version: "19", evidence: ["file:package.json"] },
  { index: 2, kind: "server", name: "Fastify", version: null, evidence: ["file:package.json"] },
  { index: 3, kind: "database", name: "Postgres", version: "16", evidence: ["file:compose.yml"] },
];

function arch(over: Partial<OnboardingArchitectureSection> = {}): OnboardingArchitectureSection {
  return { kind: "architecture", status: "ok", reason: null, body_md: "Summary.", statements: [], diagram: DIAGRAM, ...over };
}

function renderSection(section: OnboardingArchitectureSection) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ onboarding }}>
      <ArchitectureSection section={section} />
    </NextIntlClientProvider>,
  );
}

function strokeOf(container: HTMLElement, id: string): string {
  const shape = container.querySelector(`g[id^="flowchart-${id}-"]`)?.firstElementChild;
  return shape?.getAttribute("style") ?? "";
}

describe("ArchitectureSection system diagram", () => {
  it("AC-24 sets the node border to a CSS variable by kind", async () => {
    const { container } = renderSection(arch({ components: COMPONENTS }));
    await waitFor(() => expect(strokeOf(container, "n2")).toMatch(/stroke:\s*var\(--accent\)/));
    expect(strokeOf(container, "n0")).toMatch(/stroke:\s*var\(--warn\)/);
    expect(strokeOf(container, "n1")).toMatch(/stroke:\s*var\(--border-strong\)/);
    expect(strokeOf(container, "n3")).toMatch(/stroke:\s*var\(--ok\)/);
    expect(strokeOf(container, "n2")).toMatch(/!important/);
  });

  it("AC-24 uses only CSS variables, never a hard-coded colour", async () => {
    const { container } = renderSection(arch({ components: COMPONENTS }));
    await waitFor(() => expect(strokeOf(container, "n2")).toContain("var(--accent)"));
    for (const id of ["n0", "n1", "n2", "n3"]) {
      expect(strokeOf(container, id)).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(/);
    }
  });

  it("AC-24 EC-23 skips a component whose node is missing from the SVG without error", async () => {
    const extra: OnboardingComponent = { index: 7, kind: "cache", name: "Redis", version: "7", evidence: ["file:compose.yml"] };
    const { container } = renderSection(arch({ components: [...COMPONENTS, extra] }));
    await waitFor(() => expect(strokeOf(container, "n2")).toContain("var(--accent)"));
    expect(container.querySelector('g[id^="flowchart-n7-"]')).toBeNull();
  });

  it("AC-26 gives the diagram role img and an accessible name listing names and versions in index order", async () => {
    const { container } = renderSection(arch({ components: [COMPONENTS[2]!, COMPONENTS[0]!, COMPONENTS[3]!, COMPONENTS[1]!] }));
    await waitFor(() => expect(container.querySelector('[role="img"]')).not.toBeNull());
    const img = screen.getByRole("img", { name: /System diagram/ });
    const name = img.getAttribute("aria-label") ?? "";
    expect(name).toContain("Nginx 1.27");
    expect(name).toContain("React 19");
    expect(name).toContain("Postgres 16");
    expect(name).toContain("Fastify");
    expect(name.indexOf("Nginx")).toBeLessThan(name.indexOf("React"));
    expect(name.indexOf("React")).toBeLessThan(name.indexOf("Fastify"));
    expect(name.indexOf("Fastify")).toBeLessThan(name.indexOf("Postgres"));
  });

  it("AC-26 defines the diagramLabel string under onboarding.architecture", () => {
    expect((onboarding as { architecture?: { diagramLabel?: string } }).architecture?.diagramLabel ?? "").toMatch(/\{components\}/);
  });

  it("AC-23 renders the diagram with no interactive element", async () => {
    const { container } = renderSection(arch({ components: COMPONENTS }));
    await waitFor(() => expect(container.querySelector('[role="img"]')).not.toBeNull());
    const img = screen.getByRole("img", { name: /System diagram/ });
    expect(img.hasAttribute("tabindex")).toBe(false);
    for (const el of [img, ...Array.from(img.querySelectorAll("*"))]) {
      expect(el.hasAttribute("tabindex")).toBe(false);
      expect(el.hasAttribute("onclick")).toBe(false);
      expect(el.hasAttribute("href")).toBe(false);
    }
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.querySelector("a, button, [tabindex]")).toBeNull();
  });

  it("AC-25 EC-20 renders an old tour without components uncoloured, unnamed and without error", async () => {
    const { container } = renderSection(arch());
    await waitFor(() => expect(container.querySelector("svg")).not.toBeNull());
    for (const id of ["n0", "n1", "n2", "n3"]) expect(strokeOf(container, id)).toBe("");
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("Summary.")).toBeTruthy();
  });
});
