import { describe, it, expect } from "vitest";
import { NAV } from "@devdigest/ui";
import { activeKeyFor } from "./helpers";

describe("Onboarding Tour nav + activeKeyFor", () => {
  it("AC-38 NAV has the Onboarding Tour item between Pull Requests and Project Context", () => {
    const keys = NAV.flatMap((g) => g.items).map((i) => i.key);
    const i = keys.indexOf("onboarding-tour");
    expect(i).toBeGreaterThan(-1);
    expect(keys[i - 1]).toBe("pulls");
    expect(keys[i + 1]).toBe("context");
    const item = NAV.flatMap((g) => g.items).find((x) => x.key === "onboarding-tour")!;
    expect(item.label).toBe("Onboarding Tour");
    expect(item.href).toBe("/repos/:repoId/onboarding");
    // activeKeyFor highlights it on exactly /onboarding and /repos/<id>/onboarding
    expect(activeKeyFor("/onboarding")).toBe("onboarding-tour");
    expect(activeKeyFor("/repos/x/onboarding")).toBe("onboarding-tour");
  });

  it("EC-29 (AC-38) a path merely containing /onboarding is not the tour", () => {
    expect(activeKeyFor("/repos/x/pulls/9/onboarding-notes")).toBe("pulls");
    expect(activeKeyFor("/repos/x/onboarding-notes")).not.toBe("onboarding-tour");
    expect(activeKeyFor("/repos/x/context/onboarding")).not.toBe("onboarding-tour");
    expect(activeKeyFor("/repos/x/pulls")).toBe("pulls");
  });
});
