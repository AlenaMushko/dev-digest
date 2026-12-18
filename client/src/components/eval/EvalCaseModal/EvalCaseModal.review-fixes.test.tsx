import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithIntl } from "@/test/render-intl";

const h = vi.hoisted(() => {
  const run = { current: undefined as unknown };
  const saveResult = { current: undefined as unknown };
  const save = {
    mutate: vi.fn((_v: unknown, o?: { onSuccess?: (r: unknown) => void }) => o?.onSuccess?.(saveResult.current)),
    isPending: false,
    isError: false,
    error: null,
  };
  const start = { mutate: vi.fn(), isPending: false, isError: false, error: null };
  return { run, saveResult, save, start };
});
vi.mock("@/lib/hooks/eval", () => ({
  useSaveEvalCase: () => h.save,
  useStartEvalRun: () => h.start,
  useEvalRun: () => ({ data: h.run.current, isLoading: false, isError: false }),
  useEvalCaseDraft: () => ({ data: undefined, isLoading: false, isError: false }),
}));

import { EvalCaseModal } from "./EvalCaseModal";

/** Review fixes M-1 (AC-48 notice after Save) and M-6 (AC-41 failed-run state). */

const DIFF = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,2 @@\n a\n+b";
const draft = {
  name: "case-1",
  input_diff: DIFF,
  input_files: null,
  input_meta: null,
  expected_output: [{ expect: "must_find", file: "a.ts", start_line: 2, end_line: 2 }],
  stale_diff: false,
  existing_case_id: null,
  redactions: {},
};
const savedCase = { id: "c1", name: "case-1" };

beforeEach(() => {
  h.run.current = undefined;
  h.saveResult.current = undefined;
  h.save.mutate.mockClear();
});
afterEach(cleanup);

describe("M-1 AC-48 notice after Save", () => {
  it("keeps the modal open with a masked-secrets notice when the server masked something, and blocks a second Save", () => {
    h.saveResult.current = { case: savedCase, redactions: { sk: 2 } };
    const onClose = vi.fn();
    const onSaved = vi.fn();
    renderWithIntl(<EvalCaseModal agentId="ag1" draft={draft as never} onClose={onClose} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(onSaved).toHaveBeenCalledWith(savedCase);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getAllByText(/masked/i).length).toBeGreaterThan(0);
    expect((screen.getByRole("button", { name: /^save$/i }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: /^close$/i }).at(-1)!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes right away when nothing was masked", () => {
    h.saveResult.current = { case: savedCase, redactions: {} };
    const onClose = vi.fn();
    renderWithIntl(<EvalCaseModal agentId="ag1" draft={draft as never} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("M-6 AC-41 failed single-case run", () => {
  it("shows the run error instead of staying silent", () => {
    h.run.current = { id: "r1", status: "failed", error: "provider down", results: [] };
    renderWithIntl(
      <EvalCaseModal
        agentId="ag1"
        evalCase={{ ...draft, id: "c1", owner_kind: "agent", owner_id: "ag1", notes: null, source_finding_id: null, created_at: "", updated_at: "" } as never}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole("alert").textContent).toMatch(/provider down/);
  });
});
