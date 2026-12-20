import { describe, it, expect } from "vitest";
import { NAV } from "@devdigest/ui";
import { activeKeyFor } from "./helpers";

const items = () => NAV.flatMap((g) => g.items);

describe("Multi-Agent Review nav", () => {
  it("AC-66 NAV has a Multi-Agent Review item linking to /repos/:repoId/multi-agent", () => {
    const item = items().find((i) => i.label === "Multi-Agent Review");
    expect(item).toBeDefined();
    expect(item!.href).toBe("/repos/:repoId/multi-agent");
  });

  it("AC-66 the item is highlighted on the results and the Configure run routes only", () => {
    const item = items().find((i) => i.label === "Multi-Agent Review");
    expect(item).toBeDefined();
    expect(activeKeyFor("/repos/x/multi-agent")).toBe(item!.key);
    expect(activeKeyFor("/repos/x/multi-agent/new")).toBe(item!.key);
    expect(activeKeyFor("/repos/x/pulls")).not.toBe(item!.key);
  });
});
