import { describe, it, expect } from "vitest";
import { resolveScreen } from "./helpers";

const ok = (ids: string[]) => ({ status: "success" as const, ids });

describe("resolveScreen", () => {
  it("AC-157 no pr is noPr", () => {
    expect(resolveScreen({ pr: null, run: null, pullIds: ["p1"], history: ok([]) }).kind).toBe("noPr");
  });

  it("AC-99 a pr outside the repo is notFound, even with a run param", () => {
    expect(resolveScreen({ pr: "x", run: "r1", pullIds: ["p1"], history: ok(["r1"]) }).kind).toBe("notFound");
  });

  it("AC-101 waits for the repo's PRs before deciding", () => {
    expect(resolveScreen({ pr: "p1", run: null, pullIds: undefined, history: ok([]) }).kind).toBe("loading");
  });

  it("AC-51 an explicit run is shown without waiting for the history", () => {
    expect(resolveScreen({ pr: "p1", run: "r9", pullIds: ["p1"], history: { status: "pending", ids: [] } })).toEqual({
      kind: "show",
      runId: "r9",
    });
  });

  it("AC-155 without a run param the newest run (first of the history) is shown", () => {
    expect(resolveScreen({ pr: "p1", run: null, pullIds: ["p1"], history: ok(["r2", "r1"]) })).toEqual({ kind: "show", runId: "r2" });
  });

  it("AC-156 a PR without runs is noRun; a failed history is historyError; a pending one is loading", () => {
    expect(resolveScreen({ pr: "p1", run: null, pullIds: ["p1"], history: ok([]) }).kind).toBe("noRun");
    expect(resolveScreen({ pr: "p1", run: null, pullIds: ["p1"], history: { status: "error", ids: [] } }).kind).toBe("historyError");
    expect(resolveScreen({ pr: "p1", run: null, pullIds: ["p1"], history: { status: "pending", ids: [] } }).kind).toBe("loading");
  });
});
