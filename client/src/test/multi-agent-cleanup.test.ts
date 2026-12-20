import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const CLIENT = process.cwd();
const SRC = join(CLIENT, "src");
// Built from parts so this file never contains the identifier it forbids.
const OLD = "RunReview" + "Dropdown";
const PICKER = join(SRC, "app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.tsx");
const HEADER = join(SRC, "app/repos/[repoId]/pulls/[number]/_components/PrDetailHeader/PrDetailHeader.tsx");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const p = join(dir, name);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}
const read = (p: string) => readFileSync(p, "utf8");
const json = (ns: string) => JSON.parse(read(join(CLIENT, "messages/en", `${ns}.json`)));
const flat = (o: Record<string, unknown>, prefix = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === "object" ? flat(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`],
  );

describe("multi-agent cleanup", () => {
  it("AC-106 no old dropdown directory, file, import or test remains under client/src", () => {
    const files = walk(SRC);
    const named = files.filter((f) => relative(SRC, f).split("/").some((seg) => seg.includes(OLD)));
    expect(named.map((f) => relative(SRC, f))).toEqual([]);
    const self = join(SRC, "test/multi-agent-cleanup.test.ts");
    const mentions = files
      .filter((f) => /\.(ts|tsx)$/.test(f) && f !== self)
      .filter((f) => read(f).includes(OLD));
    expect(mentions.map((f) => relative(SRC, f))).toEqual([]);
  });

  it("AC-38 the PR header renders AgentPicker", () => {
    const src = read(HEADER);
    expect(src).toMatch(/AgentPicker/);
  });

  it("AC-173 every prReview.runReview.* key is used by AgentPicker.tsx and every key it uses exists", () => {
    const src = read(PICKER);
    const keys = Object.keys(json("prReview").runReview as Record<string, string>);
    const unused = keys.filter((k) => !src.includes(`runReview.${k}`));
    expect(unused).toEqual([]);
    const used = [...src.matchAll(/runReview\.([A-Za-z]+)/g)].map((m) => m[1]!);
    expect(used.filter((k) => !keys.includes(k))).toEqual([]);
  });

  it("AC-173 NFR-7 every runs.* key named by the spec exists and the fan-out via p-queue text is gone", () => {
    const have = new Set(flat(json("runs")));
    const hasPrefix = (k: string) => [...have].some((h) => h === k || h.startsWith(`${k}.`));
    const named = [
      "estimate.costPartial", "estimate.durationUnknown", "estimate.noData", "estimate.scope",
      "picker.disabled", "picker.run", "picker.clear",
      "errors.inProgress", "errors.invalid", "errors.notFound", "errors.keyReused", "errors.rateLimited", "errors.network", "errors.loadFailed", "errors.retry",
      "page.noRun", "page.noRun.bodySelect", "page.notFound", "page.running", "page.recovered", "page.costPartial", "page.costUnknown", "page.costScope", "page.singleAgent", "page.sequential",
      "column.deletedAgent", "column.failedNoReason",
      "conflicts.empty", "conflicts.emptyConflicts", "conflicts.needTwo", "conflicts.ungrouped", "conflicts.flagged", "conflicts.didNotFlag", "conflicts.pending", "conflicts.failed", "conflicts.cancelled", "conflicts.reason.severity", "conflicts.reason.category",
      "actions.learnSoon", "actions.evalSoon",
    ];
    expect(named.filter((k) => !hasPrefix(k))).toEqual([]);
    expect(read(join(CLIENT, "messages/en/runs.json"))).not.toContain("fan-out via p-queue");
  });
});
