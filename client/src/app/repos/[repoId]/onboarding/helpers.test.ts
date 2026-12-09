import { describe, it, expect, vi, afterEach } from "vitest";
import type { OnboardingCoverage, OnboardingTour } from "@devdigest/shared";
import { copyText, coverageReasons, githubBlobUrl, subtitleFor } from "./helpers";

const SHA = "abc123";
const cov = (over: Partial<OnboardingCoverage> = {}): OnboardingCoverage =>
  ({
    index_status: "full", index_reason: null, files_indexed: 412, index_complete: true, index_bounded: null,
    hotness_available: true, llm: "ok", ecosystem: "js_ts", index_sha: SHA, head_sha: SHA,
    head_matches_index: true, snapshot: "consistent", ...over,
  }) as OnboardingCoverage;
const tour = (status = "ok") => ({ sections: [{ status }, { status: "ok" }] }) as unknown as OnboardingTour;
const t = (key: string, v?: { files: number; when: string }) =>
  key === "bounded" ? "bounded" : `Generated from index of ${v!.files} files · last refreshed ${v!.when}`;

afterEach(() => vi.unstubAllGlobals());

describe("githubBlobUrl", () => {
  it("pins to index_sha and encodes each path segment", () => {
    expect(githubBlobUrl("acme", "api", SHA, "src/my dir/a#b.ts")).toBe(
      `https://github.com/acme/api/blob/${SHA}/src/my%20dir/a%23b.ts`,
    );
  });
  it("returns null without an index_sha", () => {
    expect(githubBlobUrl("acme", "api", null, "a.ts")).toBeNull();
  });
});

describe("subtitleFor", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const at = "2026-12-09T09:00:00Z";
  it("shows the file count and relative time, not bounded", () => {
    const s = subtitleFor(cov(), at, t, { now });
    expect(s).toMatch(/index of 412 files · last refreshed .*3 hours ago/);
    expect(s).not.toMatch(/bounded/);
  });
  it.each([
    { index_status: "partial" },
    { index_reason: "repo_too_large" },
    { index_complete: false },
  ] as Partial<OnboardingCoverage>[])("appends bounded for %j", (over) => {
    expect(subtitleFor(cov(over), at, t, { now })).toMatch(/ · bounded$/);
  });
});

describe("coverageReasons", () => {
  it("is empty when everything is fine", () => expect(coverageReasons(tour(), cov())).toEqual([]));
  it.each([
    [{ llm: "failed" }, "llmFailed"],
    [{ snapshot: "changed" }, "snapshotChanged"],
    [{ index_complete: false }, "indexCapped"],
    [{ index_complete: null }, "indexUnknown"],
    [{ hotness_available: false }, "pageRankOnly"],
    [{ head_matches_index: false }, "newerCheckout"],
  ] as [Partial<OnboardingCoverage>, string][])("maps %j to %s", (over, key) => {
    expect(coverageReasons(tour(), cov(over))).toEqual([key]);
  });
  it("reports a non-ok section", () => expect(coverageReasons(tour("degraded"), cov())).toEqual(["ecosystem"]));
});

describe("copyText", () => {
  it("resolves true on success", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("x")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("x");
  });
  it("resolves false on rejection or missing clipboard", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: async () => { throw new Error("no"); } } });
    expect(await copyText("x")).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(await copyText("x")).toBe(false);
  });
});
