import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/api";
import { isSaveShortcut, normalizeEol, saveErrorKey, toKiB, utf8ByteLength } from "./helpers";

describe("normalizeEol", () => {
  it("turns CRLF and CR into LF", () => {
    expect(normalizeEol("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  });
});

describe("utf8ByteLength / toKiB", () => {
  it("counts bytes, not characters", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("щ")).toBe(2);
  });
  it("rounds to one decimal", () => {
    expect(toKiB(65536)).toBe(64);
    expect(toKiB(1536)).toBe(1.5);
  });
});

describe("saveErrorKey", () => {
  it("maps known codes", () => {
    expect(saveErrorKey(new ApiError("x", 413, "context_doc_too_large"))).toBe("editor.saveError.context_doc_too_large");
  });
  it("falls back to generic", () => {
    expect(saveErrorKey(new ApiError("x", 500, "weird"))).toBe("editor.saveError.generic");
    expect(saveErrorKey(new Error("net"))).toBe("editor.saveError.generic");
  });
});

describe("isSaveShortcut", () => {
  const e = { key: "s", ctrlKey: false, metaKey: false, altKey: false };
  it("accepts Ctrl/Cmd+S in either case", () => {
    expect(isSaveShortcut({ ...e, ctrlKey: true })).toBe(true);
    expect(isSaveShortcut({ ...e, metaKey: true, key: "S" })).toBe(true);
  });
  it("rejects plain S, Alt and other keys", () => {
    expect(isSaveShortcut(e)).toBe(false);
    expect(isSaveShortcut({ ...e, ctrlKey: true, altKey: true })).toBe(false);
    expect(isSaveShortcut({ ...e, ctrlKey: true, key: "a" })).toBe(false);
  });
});
