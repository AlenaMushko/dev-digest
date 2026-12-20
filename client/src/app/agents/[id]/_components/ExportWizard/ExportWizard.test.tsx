import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { screen, cleanup, fireEvent, within } from "@testing-library/react";
import type { CiPreflight } from "@devdigest/shared";
import { NextIntlClientProvider } from "next-intl";
import { ToastProvider } from "@/lib/toast";
import { renderIntl, msg, ciMessages, preflight, preview, mutation, query, WORKFLOW_PATH } from "@/test/ci-fixtures";

const h = vi.hoisted(() => ({
  repos: [] as { id: string; full_name: string }[],
  preflight: undefined as unknown,
  previewFor: undefined as unknown as (input: { triggers?: string[] }) => unknown,
  previewInputs: [] as { triggers?: string[] }[],
  exp: undefined as unknown as ReturnType<typeof import("@/test/ci-fixtures").mutation>,
  zip: undefined as unknown as ReturnType<typeof import("@/test/ci-fixtures").mutation>,
}));

vi.mock("@/lib/hooks/core", () => ({ useRepos: () => ({ data: h.repos, isPending: false }) }));
vi.mock("@/lib/hooks/ci", () => ({
  useCiPreflight: () => ({ data: h.preflight, isPending: false, isError: false, error: null, refetch: vi.fn() }),
  useCiPreview: (_id: string, input: { triggers?: string[] } | null) => {
    if (input) h.previewInputs.push(input);
    return { data: input ? h.previewFor(input) : undefined, isPending: false, isError: false, error: null, refetch: vi.fn() };
  },
  useCiExport: () => h.exp,
  useCiExportZip: () => h.zip,
}));

import { ExportWizard } from "./ExportWizard";

afterEach(cleanup);
beforeEach(() => {
  h.repos = [{ id: "r1", full_name: "acme/widgets" }, { id: "r2", full_name: "acme/gadgets" }];
  h.preflight = preflight();
  h.previewInputs = [];
  h.previewFor = (input) => preview(3, `# gen ${(input.triggers ?? []).join(",")}\non:\n  pull_request: {}\n`);
  h.exp = mutation();
  h.zip = mutation();
});

const open = (props: Partial<React.ComponentProps<typeof ExportWizard>> = {}) =>
  renderIntl(<ExportWizard agentId="ag1" agentName="Security Reviewer" open onClose={props.onClose ?? (() => {})} {...props} />);
const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const next = () => fireEvent.click(btn(msg("exportWizard.continue")));
const pickRepo = (name = "acme/widgets") => fireEvent.click(screen.getByText(name));
const toConfigure = () => { pickRepo(); next(); next(); };
const toInstall = () => { toConfigure(); next(); };
const trigger = (t: string) => screen.getByRole("checkbox", { name: `pull_request:${t}` }) as HTMLInputElement;

describe("Target step (AC-1, AC-2, AC-3)", () => {
  it("AC-1: opens as a dialog with the four steps and Target active", () => {
    open();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    for (const k of ["target", "preview", "configure", "install"]) expect(screen.getByText(msg(`exportWizard.steps.${k}`))).toBeInTheDocument();
    expect(screen.getByText(msg("exportWizard.steps.target")).closest("[aria-current]")).toHaveAttribute("aria-current", "step");
    expect(screen.getByText(msg("exportWizard.steps.preview")).closest("[aria-current='step']")).toBeNull();
  });

  it("AC-1: renders nothing while closed and the dialog once opened", () => {
    const { rerender } = open({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    // RTL's rerender replaces the whole tree, so the providers renderIntl added must be re-supplied.
    rerender(
      <NextIntlClientProvider locale="en" messages={{ ci: ciMessages }} onError={() => {}} getMessageFallback={({ namespace, key }) => `${namespace}.${key}`}>
        <ToastProvider>
          <ExportWizard agentId="ag1" agentName="Security Reviewer" open onClose={() => {}} />
        </ToastProvider>
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("AC-2: GitHub Actions is preselected and labelled recommended; the other targets are disabled Coming soon cards", () => {
    open();
    const gha = screen.getByText(msg("exportWizard.targets.gha")).closest("[role],[aria-checked],button,label")!;
    expect(gha).toHaveTextContent(msg("exportWizard.recommended"));
    expect(gha.getAttribute("aria-checked") ?? gha.getAttribute("aria-pressed") ?? (gha.querySelector("input:checked") ? "true" : null)).toBe("true");
    for (const k of ["circle", "jenkins", "cli"]) {
      const card = screen.getByText(msg(`exportWizard.targets.${k}`)).closest("[aria-disabled]");
      expect(card, k).toHaveAttribute("aria-disabled", "true");
      expect(card).toHaveTextContent("Coming soon");
    }
  });

  it("AC-2: a disabled target cannot be selected", () => {
    open();
    fireEvent.click(screen.getByText(msg("exportWizard.targets.jenkins")));
    expect(screen.getByText(msg("exportWizard.targets.gha")).closest("[aria-disabled='true']")).toBeNull();
  });

  it("AC-3: offers exactly the workspace repositories and no free-text repository field", () => {
    open();
    expect(screen.getByText("acme/widgets")).toBeInTheDocument();
    expect(screen.getByText("acme/gadgets")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(msg("exportWizard.repoPlaceholder"))).toBeNull();
    expect(screen.queryByText("stranger/other")).toBeNull();
  });

  it("AC-3: Continue stays disabled until a repository is chosen", () => {
    open();
    expect(btn(msg("exportWizard.continue"))).toBeDisabled();
    pickRepo();
    expect(btn(msg("exportWizard.continue"))).toBeEnabled();
  });
});

describe("Preview step (AC-10, AC-20)", () => {
  it.each([3, 6])("AC-10: lists exactly the %i files returned by the server preview", (n) => {
    h.previewFor = () => preview(n);
    open();
    pickRepo(); next();
    const paths = preview(n).files.map((f) => f.path);
    for (const p of paths) expect(screen.getByText(p)).toBeInTheDocument();
    expect(screen.queryAllByText(/^\.devdigest\/file-\d+\.txt$|devdigest-review\.yml$/)).toHaveLength(n);
  });

  it("AC-20: editing the workflow marks it edited and sends the edited text as workflow_yaml", () => {
    open();
    pickRepo(); next();
    const box = screen.getByRole("textbox", { name: new RegExp(WORKFLOW_PATH.split("/").pop()!.replace(".", "\\.")) });
    fireEvent.change(box, { target: { value: "on:\n  pull_request: {}\n# hand edit\n" } });
    expect(screen.getByText(msg("exportWizard.edited"))).toBeInTheDocument();
    next(); next();
    fireEvent.click(screen.getByRole("radio", { name: msg("exportWizard.installCardTitle") }));
    fireEvent.click(btn(msg("exportWizard.install")));
    expect(h.exp.mutate.mock.calls[0]![0]).toMatchObject({ workflow_yaml: "on:\n  pull_request: {}\n# hand edit\n" });
  });

  it("AC-20: only the workflow file is editable", () => {
    open();
    pickRepo(); next();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
  });
});

describe("Configure step (AC-21, AC-23, AC-24, AC-25, AC-26, AC-28, AC-29, AC-30)", () => {
  it("AC-21: opened and synchronize are selected and reopened is not", () => {
    open(); toConfigure();
    expect(trigger("opened").checked).toBe(true);
    expect(trigger("synchronize").checked).toBe(true);
    expect(trigger("reopened").checked).toBe(false);
  });

  it("AC-23: with no trigger selected Continue is disabled and the trigger-required message shows", () => {
    open(); toConfigure();
    fireEvent.click(trigger("opened")); fireEvent.click(trigger("synchronize"));
    expect(btn(msg("exportWizard.continue"))).toBeDisabled();
    expect(screen.getByText(msg("exportWizard.triggerRequired"))).toBeInTheDocument();
  });

  it("AC-24: changing triggers without a hand edit requests a new preview with those triggers", () => {
    open(); toConfigure();
    h.previewInputs = [];
    fireEvent.click(trigger("reopened"));
    expect(h.previewInputs.at(-1)!.triggers).toEqual(["opened", "synchronize", "reopened"]);
  });

  it("AC-24: changing post_as requests a new preview", () => {
    open(); toConfigure();
    h.previewInputs = [];
    fireEvent.click(screen.getByRole("radio", { name: msg("exportWizard.postAs.prComment") }));
    expect((h.previewInputs.at(-1) as { post_as?: string }).post_as).toBe("pr_comment");
  });

  it("AC-25: with a hand-edited workflow, changing triggers asks first and leaves the text unchanged", () => {
    open();
    pickRepo(); next();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "# MY EDIT\non:\n  pull_request: {}\n" } });
    next();
    fireEvent.click(trigger("reopened"));
    const dlg = screen.getByRole("alertdialog");
    expect(within(dlg).getByRole("button", { name: "Regenerate (discard my edits)" })).toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "Keep my edits" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: msg("exportWizard.back") }));
    expect(screen.getByRole("textbox")).toHaveValue("# MY EDIT\non:\n  pull_request: {}\n");
  });

  it("AC-25: \"Regenerate\" replaces the edit with the generated workflow", () => {
    open();
    pickRepo(); next();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "# MY EDIT\n" } });
    next();
    fireEvent.click(trigger("reopened"));
    fireEvent.click(screen.getByRole("button", { name: "Regenerate (discard my edits)" }));
    fireEvent.click(screen.getByRole("button", { name: msg("exportWizard.back") }));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toContain("# gen opened,synchronize,reopened");
    expect(screen.queryByText(msg("exportWizard.edited"))).toBeNull();
  });

  it("AC-25: \"Keep my edits\" keeps the edit and the edited marker", () => {
    open();
    pickRepo(); next();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "# MY EDIT\n" } });
    next();
    fireEvent.click(trigger("reopened"));
    fireEvent.click(screen.getByRole("button", { name: "Keep my edits" }));
    fireEvent.click(screen.getByRole("button", { name: msg("exportWizard.back") }));
    expect(screen.getByRole("textbox")).toHaveValue("# MY EDIT\n");
    expect(screen.getByText(msg("exportWizard.edited"))).toBeInTheDocument();
  });

  it.each(["configured", "missing", "unknown"] as const)("AC-26: shows the provider secret state %s and GITHUB_TOKEN as provided by the runtime", (state) => {
    h.preflight = preflight({ secrets: [{ name: "OPENAI_API_KEY", state }] });
    open(); toConfigure();
    expect(screen.getByText("OPENAI_API_KEY")).toBeInTheDocument();
    expect(screen.getByText(msg(`exportWizard.secretState.${state}`))).toBeInTheDocument();
    expect(screen.getByText("GITHUB_TOKEN")).toBeInTheDocument();
    expect(screen.getByText(msg("exportWizard.githubTokenNote"))).toBeInTheDocument();
  });

  it.each(["missing", "unknown"] as const)("AC-28: a %s secret warns without blocking Continue or Install", (state) => {
    h.preflight = preflight({ secrets: [{ name: "OPENAI_API_KEY", state }] });
    open(); toConfigure();
    expect(screen.getByText(msg("exportWizard.secretWarning"))).toBeInTheDocument();
    expect(btn(msg("exportWizard.continue"))).toBeEnabled();
    next();
    expect(btn(msg("exportWizard.install"))).toBeEnabled();
  });

  it("AC-28: a configured secret shows no warning", () => {
    open(); toConfigure();
    expect(screen.queryByText(msg("exportWizard.secretWarning"))).toBeNull();
  });

  it("AC-29: offers GitHub review (default, recommended), PR comment and None, with the help text", () => {
    open(); toConfigure();
    const review = screen.getByRole("radio", { name: new RegExp(msg("exportWizard.postAs.githubReview")) });
    expect(review).toBeChecked();
    expect(review.closest("label,div")).toHaveTextContent(msg("exportWizard.recommended"));
    expect(screen.getByRole("radio", { name: msg("exportWizard.postAs.prComment") })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: msg("exportWizard.postAs.none") })).not.toBeChecked();
    const help = screen.getByText(msg("exportWizard.postAsHelp"));
    expect(help.textContent).toMatch(/native verdict/i);
    expect(help.textContent).toMatch(/not a native approval/i);
  });

  it("AC-30: shows the merge-blocking hint (Fail CI on, then a required status check) and no GitHub App requirement", () => {
    open(); toConfigure();
    const hint = screen.getByText(msg("exportWizard.blockMergeDesc"));
    expect(hint.textContent).toMatch(/Fail CI on/);
    expect(hint.textContent).toMatch(/required status check/i);
    expect(document.body.textContent).not.toMatch(/Requires a GitHub App/i);
  });
});

describe("Install step (AC-6, AC-7, AC-32, AC-100)", () => {
  it("AC-32: shows both install options, the docs link, Back and Install and the file count from the preview", () => {
    h.previewFor = () => preview(6);
    open(); toInstall();
    expect(screen.getByText(msg("exportWizard.installCardTitle"))).toBeInTheDocument();
    expect(screen.getByText(msg("exportWizard.installCardBody", { repo: "acme/widgets", count: 6 }))).toBeInTheDocument();
    expect(screen.getByText("Copy files as a zip")).toBeInTheDocument();
    const docs = screen.getByRole("link", { name: /GitHub Action setup docs/i });
    expect(docs).toHaveAttribute("href", expect.stringMatching(/^https:\/\//));
    expect(btn(msg("exportWizard.back"))).toBeEnabled();
    expect(btn(msg("exportWizard.install"))).toBeEnabled();
  });

  it("AC-32: Install sends the explicit triggers, post_as and the previewed fingerprint", () => {
    open(); toInstall();
    fireEvent.click(btn(msg("exportWizard.install")));
    expect(h.exp.mutate.mock.calls[0]![0]).toMatchObject({ repo: "acme/widgets", triggers: ["opened", "synchronize"], post_as: "github_review", expected_fingerprint: "p".repeat(64) });
  });

  it("AC-6: without a PAT the PR option is disabled with the reason and the ZIP stays enabled", () => {
    h.preflight = preflight({ can_open_pr: false, blocked_reason: "No GitHub token configured", checks: { ...preflight().checks, pat_present: "missing" } });
    open(); toInstall();
    const pr = screen.getByText(msg("exportWizard.installCardTitle")).closest("[aria-disabled]");
    expect(pr).toHaveAttribute("aria-disabled", "true");
    expect(pr).toHaveTextContent("No GitHub token configured");
    expect(screen.getByText("Copy files as a zip").closest("[aria-disabled='true']")).toBeNull();
  });

  it("AC-6: Install with the ZIP option downloads the ZIP and never opens a PR", () => {
    h.preflight = preflight({ can_open_pr: false, blocked_reason: "x" });
    open(); toInstall();
    fireEvent.click(btn(msg("exportWizard.install")));
    expect(h.zip.mutate).toHaveBeenCalledTimes(1);
    expect(h.exp.mutate).not.toHaveBeenCalled();
  });

  it("AC-7: provider_unsupported disables both install options and shows the unsupported message", () => {
    h.preflight = preflight({ error_code: "provider_unsupported", can_open_pr: false, secrets: [] });
    open(); toInstall();
    expect(screen.getByText(msg("exportWizard.providerUnsupported"))).toBeInTheDocument();
    expect(screen.getByText(msg("exportWizard.installCardTitle")).closest("[aria-disabled]")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Copy files as a zip").closest("[aria-disabled]")).toHaveAttribute("aria-disabled", "true");
    expect(btn(msg("exportWizard.install"))).toBeDisabled();
  });

  it("AC-100: states the workflow is not a tamper-proof security gate and recommends rules, CODEOWNERS and code-owner review", () => {
    open(); toInstall();
    const t = screen.getByText(msg("exportWizard.trustNotice")).textContent!;
    expect(t).toMatch(/not a tamper-proof security gate/i);
    expect(t).toMatch(/\.github\/workflows/);
    expect(t).toMatch(/\.devdigest/);
    expect(t).toMatch(/CODEOWNERS/);
    expect(t).toMatch(/code-owner review/i);
  });
});

describe("Accessibility (NFR-8)", () => {
  it("AC-1 (NFR-8): the wizard is a modal dialog named by its title", () => {
    open();
    const d = screen.getByRole("dialog");
    expect(d).toHaveAttribute("aria-modal", "true");
    expect(d).toHaveAccessibleName(new RegExp(msg("exportWizard.title")));
  });

  it("AC-1 (NFR-8): Escape closes the wizard", () => {
    const onClose = vi.fn();
    open({ onClose });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("AC-1 (NFR-8): focus is moved into the dialog and Tab from the last control wraps to the first (focus trap)", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    open();
    const dlg = screen.getByRole("dialog");
    expect(dlg.contains(document.activeElement)).toBe(true);
    const focusables = Array.from(dlg.querySelectorAll<HTMLElement>("button:not([disabled]),[href],input:not([disabled]),textarea,[tabindex]:not([tabindex='-1'])"));
    focusables.at(-1)!.focus();
    fireEvent.keyDown(focusables.at(-1)!, { key: "Tab" });
    expect(dlg.contains(document.activeElement)).toBe(true);
    outside.remove();
  });

  it("AC-2 (NFR-8): disabled cards expose aria-disabled and a reason a screen reader can read", () => {
    open();
    const card = screen.getByText(msg("exportWizard.targets.circle")).closest("[aria-disabled]")!;
    expect(card).toHaveAttribute("aria-disabled", "true");
    expect(card.textContent).toMatch(/Coming soon/);
  });

  it("AC-3 (NFR-8): repository and target cards are native or ARIA controls reachable by Tab (Enter/Space operable)", () => {
    open();
    for (const label of ["acme/gadgets", msg("exportWizard.targets.gha")]) {
      const ctl = screen.getByText(label).closest("input[type='radio'],input[type='checkbox'],button,[role='radio'],[role='button']") as HTMLElement | null;
      expect(ctl, label).not.toBeNull();
      expect(ctl!.getAttribute("tabindex")).not.toBe("-1");
    }
  });

  it("AC-26 (NFR-8): secret state is conveyed as text, not by colour only", () => {
    h.preflight = preflight({ secrets: [{ name: "OPENAI_API_KEY", state: "missing" }] });
    open(); toConfigure();
    expect(screen.getByText(msg("exportWizard.secretState.missing"))).toBeVisible();
  });
});
