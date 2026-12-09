import { describe, it, expect } from "vitest";
import type { ProjectContextSnapshot } from "@devdigest/shared";
import { includedDocs, skippedDocs, copyText, modalText } from "./helpers";

const SNAP: ProjectContextSnapshot = {
  documents: [
    { path: "a.md", origin: "agent", status: "included", reason: null, tokens: 10, text: "A" },
    { path: "b.md", origin: "agent", status: "skipped", reason: "not_found", tokens: null, text: null },
    { path: "c.md", origin: "x", status: "included", reason: null, tokens: 5, text: "C" },
  ],
  total_tokens: 15,
};

describe("ProjectContextBlock helpers", () => {
  it("includedDocs keeps included docs in order", () => {
    expect(includedDocs(SNAP).map((d) => d.path)).toEqual(["a.md", "c.md"]);
    expect(skippedDocs(SNAP).map((d) => d.path)).toEqual(["b.md"]);
  });
  it("copyText joins included texts with a blank line", () => {
    expect(copyText(SNAP)).toBe("A\n\nC");
  });
  it("modalText prefixes each doc with path and tokens", () => {
    expect(modalText(SNAP, (n) => `≈ ${n}`)).toBe("a.md · ≈ 10\nA\n\nc.md · ≈ 5\nC");
  });
  it("empty snapshot gives empty strings", () => {
    const e = { documents: [], total_tokens: 0 };
    expect(copyText(e)).toBe("");
    expect(modalText(e, String)).toBe("");
  });
});
