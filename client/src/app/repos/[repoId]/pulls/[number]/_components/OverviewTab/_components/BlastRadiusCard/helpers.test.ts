import { describe, it, expect } from "vitest";
import type { BlastRadius } from "@devdigest/shared";
import { callerHref, isCapped, resolveBlastState, shortSha, toDegradedReason } from "./helpers";

const base: BlastRadius = {
  changed_symbols: [{ name: "a", file: "src/a.ts", kind: "function" }],
  downstream: [],
  summary: "s",
  head_sha: "h1",
  index_sha: "abcdef1234567",
  indexed_at: "2026-12-01T10:00:00Z",
  degraded: false,
  reason: null,
  stats: { symbols: 0, callers: 0, endpoints: 0, crons: 0 },
  truncated: false,
};
const withCallers: BlastRadius = {
  ...base,
  downstream: [
    { symbol: "a", callers: [{ name: "x", file: "src/x.ts", line: 3 }], callers_total: 1, endpoints_affected: [], crons_affected: [] },
  ],
};

describe("resolveBlastState", () => {
  it("complete index + no callers → no_callers (and no changed symbols → no_changed)", () => {
    expect(resolveBlastState(base)).toBe("no_callers");
    expect(resolveBlastState({ ...base, changed_symbols: [] })).toBe("no_changed");
  });
  it("an incomplete index is never reported as no callers — for every reason", () => {
    for (const reason of ["flag_off", "index_failed", "index_partial", "repo_too_large", "no_data"] as const) {
      expect(resolveBlastState({ ...base, degraded: true, reason })).toBe("degraded");
      expect(resolveBlastState({ ...base, changed_symbols: [], degraded: true, reason })).toBe("degraded");
    }
  });
  it("callers present → ok; partial with callers stays degraded (warning + data)", () => {
    expect(resolveBlastState(withCallers)).toBe("ok");
    expect(resolveBlastState({ ...withCallers, degraded: true, reason: "index_partial" })).toBe("degraded");
  });
});

describe("callerHref", () => {
  it("pins the link to the INDEX sha and the caller line", () => {
    expect(callerHref("acme/api", "abcdef1234567", "src/x y.ts", 3)).toBe(
      "https://github.com/acme/api/blob/abcdef1234567/src/x%20y.ts#L3",
    );
  });
  it("no index sha or repo → no link", () => {
    expect(callerHref("acme/api", null, "a.ts", 1)).toBeNull();
    expect(callerHref(null, "abc", "a.ts", 1)).toBeNull();
  });
});

describe("misc", () => {
  it("shortSha / toDegradedReason / isCapped", () => {
    expect(shortSha("abcdef1234567")).toBe("abcdef1");
    expect(shortSha(null)).toBe("");
    expect(toDegradedReason("index_partial")).toBe("index_partial");
    expect(toDegradedReason("weird")).toBe("no_data");
    expect(toDegradedReason(null)).toBe("no_data");
    expect(isCapped({ ...withCallers.downstream[0]!, callers_total: 5 })).toBe(true);
    expect(isCapped(withCallers.downstream[0]!)).toBe(false);
  });
});
