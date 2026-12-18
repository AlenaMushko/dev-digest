import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { EvalCase, EvalCaseDraft } from "@devdigest/shared";
import { renderWithIntl } from "@/test/render-intl";

const h = vi.hoisted(() => {
  const run = { current: undefined as unknown };
  const mut = (result: unknown) => ({
    mutate: vi.fn((_v: unknown, o?: { onSuccess?: (r: unknown, v: unknown, c: unknown) => void }) => o?.onSuccess?.(result, _v, undefined)),
    mutateAsync: vi.fn(async () => result),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  });
  return { run, mut, save: mut({}), start: mut({ run_id: "run-1", status: "queued" }) };
});
vi.mock("@/lib/hooks/eval", () => ({
  useSaveEvalCase: () => h.save,
  useStartEvalRun: () => h.start,
  useEvalRun: () => ({ data: h.run.current, isLoading: false, isError: false }),
  useEvalCaseDraft: () => ({ data: undefined, isLoading: false, isError: false }),
}));

import { EvalCaseModal } from "./EvalCaseModal";

/**
 * Case modal (spec AC-11, AC-12, AC-13, AC-14, AC-15, AC-39, AC-40, AC-48 notice).
 * Texts come from the spec and designs 7 / 12; queries are null-safe so a missing UI fails an assertion.
 */

const DIFF = "diff --git a/src/config.ts b/src/config.ts\n--- a/src/config.ts\n+++ b/src/config.ts\n@@ -10,3 +10,4 @@\n export const c = {\n   p: 1,\n+  k: 2,\n };";
const draft = (over: Partial<EvalCaseDraft> = {}): EvalCaseDraft => ({
  name: "hardcoded-stripe-secret-key",
  input_diff: DIFF,
  input_files: null,
  input_meta: { pr_title: "Add billing", pr_body: "Wires Stripe" },
  expected_output: [
    { expect: "must_find", file: "src/config.ts", start_line: 12, end_line: 12, severity: "CRITICAL", category: "security", title: "Hardcoded Stripe secret key" },
  ],
  stale_diff: false,
  existing_case_id: null,
  redactions: {},
  ...over,
});
const dismissedDraft = () => draft({ expected_output: [{ ...draft().expected_output[0]!, expect: "must_not_flag" }] });
const saved = (over: Partial<EvalCase> = {}): EvalCase => ({
  id: "case-1",
  owner_kind: "agent",
  owner_id: "ag1",
  name: "stripe-key-leak",
  input_diff: DIFF,
  input_files: [{ path: "a.ts", content: "const a = 1;" }],
  input_meta: null,
  expected_output: [{ expect: "must_find", file: "src/config.ts", start_line: 12, end_line: 12 }],
  notes: null,
  source_finding_id: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  ...over,
});

const ui = {
  dialog: () => screen.queryByRole("dialog"),
  save: () => screen.queryByRole("button", { name: /^save$/i }),
  runCase: () => screen.queryByRole("button", { name: /run case/i }),
  skeleton: () => screen.queryByRole("button", { name: /finding skeleton/i }),
  json: () => screen.queryByLabelText(/expected output/i) as HTMLTextAreaElement | null,
  tab: (n: RegExp) => screen.queryByRole("tab", { name: n }),
  validBadge: () => screen.queryByText(/(?<!in)valid json/i),
  invalidBadge: () => screen.queryByText(/invalid json/i),
};
/** Variables of the first save call, whichever mutate style the component uses. */
const saveVars = () => {
  const call = h.save.mutate.mock.calls[0] ?? h.save.mutateAsync.mock.calls[0];
  return (call?.[0] ?? undefined) as { agentId: string; caseId?: string; input: Record<string, unknown> } | undefined;
};
const saveCalls = () => h.save.mutate.mock.calls.length + h.save.mutateAsync.mock.calls.length;
const startCalls = () => h.start.mutate.mock.calls.length + h.start.mutateAsync.mock.calls.length;

beforeEach(() => {
  h.run.current = undefined;
  for (const m of [h.save, h.start]) {
    m.mutate.mockClear();
    m.mutateAsync.mockClear();
  }
});
afterEach(cleanup);

const open = (props: Partial<React.ComponentProps<typeof EvalCaseModal>> = {}) =>
  renderWithIntl(<EvalCaseModal agentId="ag1" onClose={() => {}} {...props} />);

describe("AC-12 input tabs and the Files tab", () => {
  it("AC-12 offers Diff, Files and PR meta tabs inside a dialog", () => {
    open({ draft: draft(), findingId: "f1" });
    // the modal is a dialog
    expect(ui.dialog()).not.toBeNull();
    // three input tabs
    expect(ui.tab(/^diff$/i)).not.toBeNull();
    expect(ui.tab(/^files$/i)).not.toBeNull();
    expect(ui.tab(/pr meta/i)).not.toBeNull();
  });

  it("AC-12 labels the Files tab as stored and shown only, and shows an empty state for null", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.tab(/^files$/i)).not.toBeNull();
    fireEvent.click(ui.tab(/^files$/i)!);
    // the persistent label
    expect(screen.queryByText(/not passed to the model/i)).not.toBeNull();
    // null input_files is an empty list, not an error
    expect(screen.queryByText(/no files/i)).not.toBeNull();
  });

  it("AC-12 adds a file entry and saves it as {path, content}", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.tab(/^files$/i)).not.toBeNull();
    fireEvent.click(ui.tab(/^files$/i)!);
    expect(screen.queryByRole("button", { name: /add file/i })).not.toBeNull();
    fireEvent.click(screen.queryByRole("button", { name: /add file/i })!);
    // an entry has a path and a content field
    expect(screen.queryByLabelText(/path/i)).not.toBeNull();
    expect(screen.queryByLabelText(/content/i)).not.toBeNull();
    fireEvent.change(screen.queryByLabelText(/path/i)!, { target: { value: "env/.env.example" } });
    fireEvent.change(screen.queryByLabelText(/content/i)!, { target: { value: "KEY=1" } });
    fireEvent.click(ui.save()!);
    // the saved input carries the entry
    expect(saveVars()?.input.input_files).toEqual([{ path: "env/.env.example", content: "KEY=1" }]);
  });

  it("AC-12 shows existing files for editing and lets the user remove one", () => {
    open({ evalCase: saved() });
    expect(ui.tab(/^files$/i)).not.toBeNull();
    fireEvent.click(ui.tab(/^files$/i)!);
    // the stored file is listed with its content
    expect(screen.queryByDisplayValue("a.ts")).not.toBeNull();
    expect(screen.queryByDisplayValue("const a = 1;")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /remove/i })).not.toBeNull();
    fireEvent.click(screen.queryByRole("button", { name: /remove/i })!);
    // the entry is gone
    expect(screen.queryByDisplayValue("a.ts")).toBeNull();
  });
});

describe("AC-11 / AC-13 saving, dismissed drafts", () => {
  it("AC-11 marks a dismissed draft as must-not-flag and creates nothing until Save is pressed", () => {
    open({ draft: dismissedDraft(), findingId: "f1" });
    // the confirm marker
    expect(screen.queryByText(/must not flag/i)).not.toBeNull();
    // opening the modal saved nothing
    expect(saveCalls()).toBe(0);
    fireEvent.click(ui.save()!);
    // Save is the single persistence path
    expect(saveCalls()).toBe(1);
    expect(saveVars()?.input).toMatchObject({ source_finding_id: "f1" });
    expect((saveVars()?.input.expected_output as { expect: string }[])[0]!.expect).toBe("must_not_flag");
  });

  it("AC-11 uses the same Save path, without the must-not-flag marker, for an accepted draft", () => {
    open({ draft: draft(), findingId: "f1" });
    // accepted: no marker
    expect(ui.save()).not.toBeNull();
    expect(screen.queryByText(/must not flag/i)).toBeNull();
    fireEvent.click(ui.save()!);
    expect(saveCalls()).toBe(1);
    // same payload shape, agent and finding id
    expect(saveVars()).toMatchObject({ agentId: "ag1", input: { source_finding_id: "f1", name: "hardcoded-stripe-secret-key" } });
  });

  it("AC-13 Save only saves: it never starts a run", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.save()).not.toBeNull();
    fireEvent.click(ui.save()!);
    // one save, zero run starts
    expect(saveCalls()).toBe(1);
    expect(startCalls()).toBe(0);
  });

  it("AC-13 saving an existing case updates it by id", () => {
    open({ evalCase: saved() });
    expect(ui.save()).not.toBeNull();
    fireEvent.click(ui.save()!);
    // update, not create
    expect(saveVars()).toMatchObject({ agentId: "ag1", caseId: "case-1" });
  });
});

describe("AC-14 existing case", () => {
  it("AC-14 offers to open the existing case instead of creating a duplicate", () => {
    const onOpenExisting = vi.fn();
    open({ draft: draft({ existing_case_id: "case-9" }), findingId: "f1", onOpenExisting });
    const offer = screen.queryByRole("button", { name: /open.*existing|existing case/i });
    // the offer is there
    expect(offer).not.toBeNull();
    fireEvent.click(offer!);
    // and points at the saved case
    expect(onOpenExisting).toHaveBeenCalledWith("case-9");
  });

  it("AC-14 shows no such offer for a fresh draft", () => {
    open({ draft: draft(), findingId: "f1" });
    // the form is there (so the absence below is meaningful)
    expect(ui.save()).not.toBeNull();
    expect(screen.queryByRole("button", { name: /open.*existing|existing case/i })).toBeNull();
  });
});

describe("AC-15 stale diff", () => {
  it("AC-15 warns, keeps Save disabled until the confirmation is ticked, then sends confirm_stale", () => {
    open({ draft: draft({ stale_diff: true }), findingId: "f1" });
    // the warning
    expect(screen.queryByText(/may not match/i)).not.toBeNull();
    // Save is blocked
    expect(ui.save()).not.toBeNull();
    expect(ui.save()).toBeDisabled();
    const confirm = screen.queryByRole("checkbox");
    // the explicit confirmation
    expect(confirm).not.toBeNull();
    fireEvent.click(confirm!);
    expect(ui.save()).toBeEnabled();
    fireEvent.click(ui.save()!);
    // the request states the confirmation
    expect(saveVars()?.input.confirm_stale).toBe(true);
  });

  it("AC-15 shows no warning and no confirmation for a fresh diff, and does not claim confirm_stale", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.save()).not.toBeNull();
    expect(ui.save()).toBeEnabled();
    // nothing to confirm
    expect(screen.queryByText(/may not match/i)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(ui.save()!);
    expect(saveVars()?.input.confirm_stale).not.toBe(true);
  });
});

describe("AC-39 expected-output editor", () => {
  it("AC-39 shows the draft as JSON with a valid badge", () => {
    open({ draft: draft(), findingId: "f1" });
    // the editor
    expect(ui.json()).not.toBeNull();
    expect(JSON.parse(ui.json()!.value)[0]).toMatchObject({ expect: "must_find", file: "src/config.ts", start_line: 12 });
    // the badge
    expect(ui.validBadge()).not.toBeNull();
    expect(ui.save()).toBeEnabled();
  });

  it("AC-39 Finding skeleton appends a must_find template at the end of the JSON", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.skeleton()).not.toBeNull();
    expect(ui.json()).not.toBeNull();
    fireEvent.click(ui.skeleton()!);
    const items = JSON.parse(ui.json()!.value) as { expect: string; title?: string }[];
    // one more item, appended after the existing one
    expect(items).toHaveLength(2);
    expect(items[0]!.title).toBe("Hardcoded Stripe secret key");
    // the template is a must_find
    expect(items[1]!.expect).toBe("must_find");
  });

  it("AC-39 disables Save and shows invalid JSON for broken JSON, and recovers when fixed", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.json()).not.toBeNull();
    fireEvent.change(ui.json()!, { target: { value: "[{" } });
    // invalid badge, no valid badge
    expect(ui.invalidBadge()).not.toBeNull();
    expect(ui.save()).toBeDisabled();
    fireEvent.click(ui.save()!);
    // a disabled Save saves nothing
    expect(saveCalls()).toBe(0);
    fireEvent.change(ui.json()!, { target: { value: "[]" } });
    // valid again: an empty array is a legal "clean diff" case
    expect(ui.validBadge()).not.toBeNull();
    expect(ui.save()).toBeEnabled();
  });

  it("AC-39 disables Save for valid JSON that holds an invalid expectation", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.json()).not.toBeNull();
    // empty file path
    fireEvent.change(ui.json()!, { target: { value: '[{"expect":"must_find","file":"","start_line":1}]' } });
    expect(ui.save()).toBeDisabled();
    // end_line before start_line
    fireEvent.change(ui.json()!, { target: { value: '[{"expect":"must_find","file":"a.ts","start_line":5,"end_line":2}]' } });
    expect(ui.save()).toBeDisabled();
    // not an array
    fireEvent.change(ui.json()!, { target: { value: '{"file":"a.ts","start_line":1}' } });
    expect(ui.save()).toBeDisabled();
  });
});

describe("AC-40 Run case", () => {
  it("AC-40 is disabled for an unsaved case", () => {
    open({ draft: draft(), findingId: "f1" });
    expect(ui.runCase()).not.toBeNull();
    expect(ui.runCase()).toBeDisabled();
    fireEvent.click(ui.runCase()!);
    // nothing started
    expect(startCalls()).toBe(0);
  });

  it("AC-40 starts a single-case run for a saved case and shows the passed result strip", () => {
    h.run.current = {
      id: "run-1", status: "succeeded", scope: "case", cases_total: 1, cases_done: 1, duration_ms: 1800, cost_usd: 0.02,
      results: [{ case_id: "case-1", name: "stripe-key-leak", status: "pass", expected: 1, got: 1, pass: true, duration_ms: 1800, cost_usd: 0.02, findings: [], dropped: [] }],
    };
    open({ evalCase: saved() });
    expect(ui.runCase()).not.toBeNull();
    expect(ui.runCase()).toBeEnabled();
    fireEvent.click(ui.runCase()!);
    // exactly one run, for this case only
    expect(startCalls()).toBe(1);
    const call = h.start.mutate.mock.calls[0] ?? h.start.mutateAsync.mock.calls[0];
    expect((call?.[0] as { case_id?: string } | undefined)?.case_id).toBe("case-1");
    // the strip: icon + text, never colour alone
    expect(screen.queryByText(/last run passed/i)).not.toBeNull();
    expect(screen.queryByText(/expected 1, got 1/i)).not.toBeNull();
  });

  it("AC-40 shows a failed result strip with the counts", () => {
    h.run.current = {
      id: "run-1", status: "succeeded", scope: "case", cases_total: 1, cases_done: 1,
      results: [{ case_id: "case-1", name: "stripe-key-leak", status: "fail", expected: 1, got: 0, pass: false, duration_ms: 900, cost_usd: 0.01, findings: [], dropped: [] }],
    };
    open({ evalCase: saved() });
    expect(ui.runCase()).not.toBeNull();
    fireEvent.click(ui.runCase()!);
    expect(screen.queryByText(/last run failed/i)).not.toBeNull();
    expect(screen.queryByText(/expected 1, got 0/i)).not.toBeNull();
  });
});

describe("AC-48 redaction notice", () => {
  it("AC-48 shows a notice when the draft had secrets masked", () => {
    open({ draft: draft({ redactions: { sk: 2 } }), findingId: "f1" });
    // the form is there
    expect(ui.save()).not.toBeNull();
    // and the user is told
    expect(screen.queryAllByText(/redact|masked/i).length).toBeGreaterThan(0);
  });

  it("AC-48 shows no notice when nothing was masked", () => {
    open({ draft: draft({ redactions: {} }), findingId: "f1" });
    expect(ui.save()).not.toBeNull();
    expect(screen.queryAllByText(/redact|masked/i)).toHaveLength(0);
  });
});

describe("AC-41 text and scope", () => {
  it("AC-41 renders no raw message keys, and no Run on save toggle", () => {
    open({ draft: draft({ stale_diff: true, redactions: { sk: 1 } }), findingId: "f1" });
    expect(ui.dialog()).not.toBeNull();
    // every string resolves through messages/en
    expect(document.body.textContent).not.toMatch(/\b(?:eval|evals|common)\.[A-Za-z]+\.[A-Za-z.]+/);
    // out of scope by user decision
    expect(within(ui.dialog()!).queryByText(/run on save/i)).toBeNull();
  });
});
