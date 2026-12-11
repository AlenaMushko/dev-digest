import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { OnboardingTour, OnboardingState } from "@devdigest/shared";

const KINDS = ["architecture", "critical_paths", "run_locally", "reading_path", "first_tasks"] as const;

function sections() {
  return [
    { kind: "architecture", status: "ok", reason: null, body_md: "# Hi", statements: [{ type: "stack", text: "TS", evidence: ["file:package.json"] }], diagram: null },
    { kind: "critical_paths", status: "ok", reason: null, items: [{ id: "c0", path: "src/a.ts", explanation: null }] },
    { kind: "run_locally", status: "ok", reason: null, steps: [{ id: "step:install", command: "pnpm install", comment: null }] },
    { kind: "reading_path", status: "degraded", reason: "index_partial", items: [{ id: "r0", path: "src/b.ts", explanation: "entry" }] },
    {
      kind: "first_tasks", status: "ok", reason: null,
      items: [{ title: "T", description: "D", kind: "read", evidence: ["file:src/a.ts"], paths: ["src/a.ts"] }],
    },
  ];
}

describe("client Onboarding contract (AC-35)", () => {
  it("AC-35 accepts exactly five sections in the contract order", () => {
    const parsed = OnboardingTour.safeParse({ sections: sections() });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.sections.map((s) => s.kind)).toEqual([...KINDS]);
  });

  it("AC-35 rejects four sections, six sections and a reordered tour", () => {
    expect(OnboardingTour.safeParse({ sections: sections().slice(0, 4) }).success).toBe(false);
    expect(OnboardingTour.safeParse({ sections: [...sections(), sections()[0]!] }).success).toBe(false);
    const swapped = sections();
    const first = swapped[0]!;
    swapped[0] = swapped[1]!;
    swapped[1] = first;
    expect(OnboardingTour.safeParse({ sections: swapped }).success).toBe(false);
  });

  it("AC-35 requires an explicit null reason (not undefined) on every section", () => {
    const s = sections() as Array<Record<string, unknown>>;
    delete s[1]!.reason;
    expect(OnboardingTour.safeParse({ sections: s }).success).toBe(false);
  });

  it("AC-35 architecture carries body_md, statements with evidence and a nullable diagram", () => {
    const withDiagram = sections();
    (withDiagram[0] as Record<string, unknown>).diagram = "flowchart TD\n n0[\"src\"]";
    expect(OnboardingTour.safeParse({ sections: withDiagram }).success).toBe(true);
    const noEvidence = sections();
    (noEvidence[0] as { statements: unknown[] }).statements = [{ type: "stack", text: "TS", evidence: [] }];
    expect(OnboardingTour.safeParse({ sections: noEvidence }).success).toBe(false);
  });

  it("AC-35 first_tasks items carry title, description, kind, evidence and paths", () => {
    const bad = sections();
    (bad[4] as { items: unknown[] }).items = [{ title: "T", description: "D", kind: "read", evidence: ["file:a"] }];
    expect(OnboardingTour.safeParse({ sections: bad }).success).toBe(false);
  });

  it("AC-35 defines OnboardingState with nullable tour and latest_generation", () => {
    const r = OnboardingState.safeParse({ tour: null, latest_generation: null, stale: false, cooldown_retry_after_seconds: null });
    expect(r.success).toBe(true);
    expect(OnboardingState.safeParse({ tour: null, stale: false }).success).toBe(false);
  });

  it("AC-35 knowledge.ts is byte-identical in the server and client copies", () => {
    const client = fs.readFileSync(path.resolve(__dirname, "../vendor/shared/contracts/knowledge.ts"));
    const server = fs.readFileSync(path.resolve(__dirname, "../../../server/src/vendor/shared/contracts/knowledge.ts"));
    expect(client.equals(server)).toBe(true);
  });
});
