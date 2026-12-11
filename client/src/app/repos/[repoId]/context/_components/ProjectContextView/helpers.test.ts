import { describe, it, expect } from "vitest";
import { baseName, buildTree } from "./helpers";

describe("baseName", () => {
  it("returns the last segment", () => {
    expect(baseName("docs/a/b.md")).toBe("b.md");
    expect(baseName("README.md")).toBe("README.md");
  });
});

describe("buildTree", () => {
  it("returns no groups for no items", () => {
    expect(buildTree([])).toEqual([]);
  });

  it("groups files by directory and sorts both levels", () => {
    const tree = buildTree([{ path: "specs/z.md" }, { path: "docs/b.md" }, { path: "docs/a.md" }, { path: "root.md" }]);
    expect(tree.map((g) => g.dir)).toEqual(["", "docs", "specs"]);
    expect(tree[1]!.files.map((f) => f.name)).toEqual(["a.md", "b.md"]);
    expect(tree[0]!.files[0]!.item.path).toBe("root.md");
  });
});
