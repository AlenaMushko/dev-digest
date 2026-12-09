import { describe, it, expect } from "vitest";
import { OnboardingTour } from "@devdigest/shared";

const COMPONENT = { index: 0, kind: "server", name: "Fastify", version: "5.1", evidence: ["file:package.json"] };

function architecture(extra: Record<string, unknown> = {}) {
  return { kind: "architecture", status: "ok", reason: null, body_md: "# Hi", statements: [], diagram: null, ...extra };
}

function tour(arch: Record<string, unknown>) {
  return {
    sections: [
      arch,
      { kind: "critical_paths", status: "ok", reason: null, items: [{ id: "c0", path: "src/a.ts", explanation: null }] },
      { kind: "run_locally", status: "ok", reason: null, steps: [{ id: "step:install", command: "pnpm install", comment: null }] },
      { kind: "reading_path", status: "ok", reason: null, items: [{ id: "r0", path: "src/b.ts", explanation: "entry" }] },
      {
        kind: "first_tasks", status: "ok", reason: null,
        items: [{ title: "T", description: "D", kind: "read", evidence: ["file:src/a.ts"], paths: ["src/a.ts"] }],
      },
    ],
  };
}

describe("client onboarding components contract", () => {
  it("AC-20 parses a stored tour without components and adds no key", () => {
    const input = tour(architecture());
    const parsed = OnboardingTour.safeParse(input);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual(input);
      expect("components" in parsed.data.sections[0]!).toBe(false);
    }
  });

  it("AC-20 accepts valid components with an explicit null version", () => {
    const parsed = OnboardingTour.safeParse(
      tour(architecture({ components: [COMPONENT, { ...COMPONENT, index: 1, kind: "database", name: "Postgres", version: null }] })),
    );
    expect(parsed.success).toBe(true);
  });

  it("AC-20 rejects an unknown kind, more than 12 components and empty evidence", () => {
    expect(OnboardingTour.safeParse(tour(architecture({ components: [{ ...COMPONENT, kind: "mainframe" }] }))).success).toBe(false);
    const thirteen = Array.from({ length: 13 }, (_, i) => ({ ...COMPONENT, index: i % 12 }));
    expect(OnboardingTour.safeParse(tour(architecture({ components: thirteen }))).success).toBe(false);
    expect(OnboardingTour.safeParse(tour(architecture({ components: [{ ...COMPONENT, evidence: [] }] }))).success).toBe(false);
  });
});
