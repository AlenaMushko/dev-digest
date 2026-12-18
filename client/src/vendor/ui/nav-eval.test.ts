import { describe, it, expect } from "vitest";
import { NAV } from "./nav";

/** AC-37: the sidebar entry. (The older nav.test.ts equality over the SKILLS LAB items is updated by T13.) */
describe("AC-37 sidebar", () => {
  const lab = () => NAV.find((g) => g.section === "SKILLS LAB");

  it("AC-37 lists Eval Dashboard in the Skills Lab group, linking to /eval", () => {
    const item = lab()?.items.find((i) => i.key === "eval");
    // the entry exists under the right key (matches app-shell/helpers.ts)
    expect(item).toBeDefined();
    expect(item?.label).toBe("Eval Dashboard");
    // the route is global, not per repo
    expect(item?.href).toBe("/eval");
  });

  it("AC-37 keeps the existing Skills Lab entries", () => {
    // the new entry is an addition, not a replacement
    expect(lab()?.items.map((i) => i.key)).toEqual(expect.arrayContaining(["eval", "skills", "agents", "conventions"]));
  });
});
