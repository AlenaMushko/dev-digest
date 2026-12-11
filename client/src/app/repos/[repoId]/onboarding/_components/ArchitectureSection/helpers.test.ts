import { describe, it, expect } from "vitest";
import type { OnboardingComponent } from "@devdigest/shared";
import { componentStrokes, componentsLabelText } from "./helpers";

const cs: OnboardingComponent[] = [
  { index: 2, kind: "database", name: "Postgres", version: "16", evidence: ["file:a"] },
  { index: 0, kind: "server", name: "Fastify", version: null, evidence: ["file:b"] },
];

describe("ArchitectureSection helpers", () => {
  it("maps node ids to kind variables", () => {
    expect(componentStrokes(cs)).toEqual({ n2: "--ok", n0: "--accent" });
  });
  it("lists names with versions in index order", () => {
    expect(componentsLabelText(cs)).toBe("Fastify, Postgres 16");
  });
});
