import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import ci from "../../../../../../messages/en/ci.json";
import agents from "../../../../../../messages/en/agents.json";

const walk = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === "string") out.push(v);
  else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, out);
  return out;
};
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : /\.(tsx?|json)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });

describe("CI UI strings", () => {
  it("AC-31: no message in ci.json or agents.json says \"Requires a GitHub App\"", () => {
    for (const s of [...walk(ci), ...walk(agents)]) expect(s).not.toMatch(/requires a github app/i);
  });

  it("AC-31: no CI component source hard-codes \"Requires a GitHub App\"", () => {
    const root = resolve(__dirname, "..");
    const dirs = [join(root, "ExportWizard"), join(root, "AgentEditor/_components/CiTab"), resolve(root, "../../../ci-runs")];
    for (const f of dirs.flatMap(sources)) expect(readFileSync(f, "utf8"), f).not.toMatch(/requires a github app/i);
  });

  it("AC-31: blockMergeDesc exists and describes the required-status-check route", () => {
    const d = (ci as { exportWizard: { blockMergeDesc?: string } }).exportWizard.blockMergeDesc;
    expect(typeof d).toBe("string");
    expect(d).toMatch(/required status check/i);
  });
});
