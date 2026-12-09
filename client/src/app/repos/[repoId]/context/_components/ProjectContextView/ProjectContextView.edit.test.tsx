import { describe, it, expect, afterEach, vi } from "vitest";
import React from "react";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider, MutationCache } from "@tanstack/react-query";
import type { SpecFile } from "@devdigest/shared";
import contextMessages from "../../../../../../../messages/en/context.json";
import commonMessages from "../../../../../../../messages/en/common.json";
import { ToastProvider, notify } from "@/lib/toast";

const REPO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const shell = vi.hoisted(() => ({
  value: {
    repoId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    setRepoId: () => {},
    repos: [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", full_name: "acme/payments-api" }],
    activeRepo: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", full_name: "acme/payments-api" },
    reposLoaded: true,
  },
}));
vi.mock("@/lib/repo-context", () => ({
  useActiveRepo: () => shell.value,
  useRepoNotFound: () => false,
  RepoProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  usePathname: () => `/repos/${REPO}/context`,
  useSearchParams: () => new URLSearchParams(),
}));

import { ProjectContextView } from "./ProjectContextView";

const MESSAGES = { context: contextMessages, common: commonMessages };
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const ARCH_PATH = "docs/architecture.md";
const API_PATH = "specs/public-api.md";
const ARCH_TEXT = "# Architecture\n\nSafe paragraph about modules.\n";
const API_TEXT = "# Public API\n\nAPI paragraph.\n";

const mk = (path: string, content: string | null, hash: string | null = HASH_A): SpecFile => ({
  path,
  type: path.startsWith("specs") ? "specs" : "docs",
  tokens: 120,
  too_large: false,
  excerpt: "x",
  content,
  content_hash: hash,
});

/** i18n helpers: read the real catalog so wording stays the implementer's, structure stays ours. */
function raw(key: string): string {
  let cur: unknown = contextMessages;
  for (const part of key.split(".")) cur = (cur as Record<string, unknown> | undefined)?.[part];
  return typeof cur === "string" ? cur : `__MISSING_${key}__`;
}
const msg = (key: string, vars: Record<string, string> = {}) =>
  Object.entries(vars).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, v), raw(key));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Regex for a message template: every `{var}` matches anything. */
const tmplRx = (key: string) => new RegExp(esc(raw(key)).replace(/\\\{[a-z]+\\\}/gi, ".+"));
const bodyText = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const dismissCount = () => screen.queryAllByRole("button", { name: "Dismiss" }).length;

type Reply = { status?: number; body?: unknown };
interface ServerOpts {
  docs?: Record<string, SpecFile | (() => Reply | Promise<Reply>)>;
  put?: (body: Record<string, string>) => Reply | Promise<Reply>;
}
function startServer(opts: ServerOpts = {}) {
  const docs: Record<string, SpecFile | (() => Reply | Promise<Reply>)> = {
    [ARCH_PATH]: mk(ARCH_PATH, ARCH_TEXT),
    [API_PATH]: mk(API_PATH, API_TEXT),
    ...(opts.docs ?? {}),
  };
  const calls: { method: string; path: string; body?: Record<string, string> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : undefined;
      calls.push({ method, path: decodeURIComponent(u.pathname), body });
      let r: Reply = { status: 404, body: { error: { code: "not_found", message: "nope" } } };
      if (method === "GET" && u.pathname === `/repos/${REPO}/context`)
        r = { body: [ARCH_PATH, API_PATH].map((p) => ({ ...mk(p, null, null), content: undefined })) };
      else if (method === "GET" && u.pathname === `/repos/${REPO}/context/file`) {
        const entry = docs[u.searchParams.get("path") ?? ""];
        r = typeof entry === "function" ? await entry() : entry ? { body: entry } : r;
      } else if (method === "GET" && u.pathname === `/repos/${REPO}/context/usage`)
        r = { body: { path: u.searchParams.get("path"), agents: 1, skills: 0 } };
      else if (method === "PUT" && u.pathname === `/repos/${REPO}/context/file`) {
        if (opts.put) r = await opts.put(body ?? {});
        else {
          const { path = "", content = "" } = body ?? {};
          const saved = mk(path, content, HASH_B);
          docs[path] = saved;
          r = { body: saved };
        }
      }
      const status = r.status ?? 200;
      return { ok: status < 400, status, statusText: String(status), json: async () => r.body } as Response;
    }),
  );
  const count = (path: string, method = "GET") => calls.filter((c) => c.path === path && c.method === method).length;
  return { calls, count, puts: () => calls.filter((c) => c.method === "PUT") };
}

function renderView() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    // Same global behaviour as providers.tsx: a mutation toasts unless it opts out with meta.inlineError.
    mutationCache: new MutationCache({
      onError: (err, _vars, _ctx, mutation) => {
        if (mutation.meta?.inlineError) return;
        notify.error(err instanceof Error ? err.message : String(err));
      },
    }),
  });
  return render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={MESSAGES}>
        <ToastProvider>
          <ProjectContextView repoId={REPO} />
        </ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});

const got = <T extends HTMLElement>(el: T | null): T => {
  expect(el).not.toBeNull();
  return el as T;
};
const see = async <T extends HTMLElement>(q: () => T | null): Promise<T> => {
  await waitFor(() => expect(q()).not.toBeNull());
  return q() as T;
};
const editBtn = () => screen.queryByRole("button", { name: /^edit$/i });
const previewBtn = () => screen.queryByRole("button", { name: /^preview$/i });
const saveBtn = () => screen.queryByRole("button", { name: new RegExp(`^(${esc(raw("editor.save"))}|${esc(raw("editor.saving"))})$`) });
const cancelBtn = () => screen.queryByRole("button", { name: new RegExp(`^${esc(raw("editor.cancel"))}$`) });
const editor = () => screen.queryByRole("textbox") as HTMLTextAreaElement | null;

async function openDoc(name = "architecture.md") {
  fireEvent.click(await see(() => screen.queryByText(name)));
  await waitFor(() => expect(got(editBtn())).toBeEnabled());
}
async function openEditor(name = "architecture.md") {
  await openDoc(name);
  fireEvent.click(got(editBtn()));
  return (await see(editor)) as HTMLTextAreaElement;
}
const type = (ta: HTMLTextAreaElement, value: string) => fireEvent.change(ta, { target: { value } });

describe("ProjectContextView edit mode", () => {
  it("AC-1 a selected document shows a Preview/Edit toggle exposing the active option as pressed", async () => {
    startServer();
    renderView();
    await openDoc();
    expect(got(previewBtn())).toHaveAttribute("aria-pressed", "true");
    expect(got(editBtn())).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(got(editBtn()));
    await see(editor);
    expect(got(editBtn())).toHaveAttribute("aria-pressed", "true");
    expect(got(previewBtn())).toHaveAttribute("aria-pressed", "false");
  });

  it("AC-2 selecting another document opens it in Preview mode", async () => {
    startServer();
    renderView();
    await openEditor();
    fireEvent.click(got(screen.queryByText("public-api.md")));
    expect(await see(() => screen.queryByRole("heading", { name: "Public API" }))).toBeInTheDocument();
    expect(editor()).toBeNull();
    expect(got(previewBtn())).toHaveAttribute("aria-pressed", "true");
  });

  it("AC-3 Edit shows a focused plain-text editor named after the path holding the loaded text", async () => {
    const content = "# H\n\n<b>bold</b>\n";
    startServer({ docs: { [ARCH_PATH]: mk(ARCH_PATH, content) } });
    renderView();
    const ta = await openEditor();
    expect(ta.tagName).toBe("TEXTAREA");
    expect(ta.value).toBe(content);
    expect(ta).toHaveAccessibleName(new RegExp(esc(ARCH_PATH)));
    await waitFor(() => expect(document.activeElement).toBe(ta));
    expect(screen.queryByRole("heading", { name: "H" })).toBeNull();
  });

  it("AC-4 a document with null content and content_hash cannot be edited and says why", async () => {
    startServer({ docs: { [ARCH_PATH]: mk(ARCH_PATH, null, null) } });
    renderView();
    fireEvent.click(await see(() => screen.queryByText("architecture.md")));
    await see(() => editBtn());
    await waitFor(() => expect(got(editBtn())).toBeDisabled());
    expect(got(editBtn())).toHaveAccessibleDescription(msg("editor.notEditable"));
  });

  it("AC-4 a document with content but a null content_hash cannot be edited", async () => {
    startServer({ docs: { [ARCH_PATH]: mk(ARCH_PATH, ARCH_TEXT, null) } });
    renderView();
    fireEvent.click(await see(() => screen.queryByText("architecture.md")));
    await see(() => screen.queryByRole("heading", { name: "Architecture" }));
    expect(got(editBtn())).toBeDisabled();
  });

  it("AC-4 Edit is disabled while the document is loading", async () => {
    startServer({ docs: { [ARCH_PATH]: () => new Promise<Reply>(() => {}) } });
    renderView();
    fireEvent.click(await see(() => screen.queryByText("architecture.md")));
    expect(got(await see(() => editBtn()))).toBeDisabled();
  });

  it("AC-4 Edit is disabled when the document request failed", async () => {
    startServer({ docs: { [ARCH_PATH]: () => ({ status: 500, body: { error: { code: "boom", message: "boom" } } }) } });
    renderView();
    fireEvent.click(await see(() => screen.queryByText("architecture.md")));
    await see(() => screen.queryByText(raw("editor.loadError")));
    expect(got(editBtn())).toBeDisabled();
  });

  it("AC-5 the editor shows markdown and HTML as plain text, with no rendered elements or links", async () => {
    const content = "# Title\n\n[site](https://example.com)\n\n<script>alert(1)</script>\n";
    startServer({ docs: { [ARCH_PATH]: mk(ARCH_PATH, content) } });
    renderView();
    const ta = await openEditor();
    expect(ta.value).toBe(content);
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("a")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Title" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("AC-6 Edit mode shows the local-only notice with the repo name; Preview does not", async () => {
    startServer();
    renderView();
    await openDoc();
    const notice = msg("editor.localOnlyNotice", { repo: "acme/payments-api" });
    expect(bodyText()).not.toContain(notice);
    fireEvent.click(got(editBtn()));
    await see(editor);
    expect(bodyText()).toContain(notice);
  });

  it("AC-7 Save is disabled until the draft differs from the loaded text and again after reverting", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    expect(got(saveBtn())).toBeDisabled();
    type(ta, `${ARCH_TEXT}x`);
    expect(got(saveBtn())).toBeEnabled();
    type(ta, ARCH_TEXT);
    expect(got(saveBtn())).toBeDisabled();
  });

  it("AC-7 EC-14 a CRLF document opened in Edit is pristine (Save disabled)", async () => {
    startServer({ docs: { [ARCH_PATH]: mk(ARCH_PATH, "# Title\r\n\r\nBody\r\n") } });
    renderView();
    const ta = await openEditor();
    expect(ta.value).toBe("# Title\n\nBody\n");
    expect(got(saveBtn())).toBeDisabled();
  });

  it("AC-7 Save is disabled when the draft exceeds 65,536 UTF-8 bytes and enabled at exactly 65,536", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "é".repeat(32768));
    expect(got(saveBtn())).toBeEnabled();
    type(ta, "é".repeat(32769));
    expect(got(saveBtn())).toBeDisabled();
  });

  it("AC-7 Save is disabled and labelled Saving… while a save request is in flight", async () => {
    startServer({ put: () => new Promise<Reply>(() => {}) });
    renderView();
    const ta = await openEditor();
    type(ta, `${ARCH_TEXT}more`);
    fireEvent.click(got(saveBtn()));
    await waitFor(() => expect(got(saveBtn())).toHaveTextContent(raw("editor.saving")));
    expect(got(saveBtn())).toBeDisabled();
  });

  it("AC-8 the unsaved marker shows while the draft differs and disappears when reverted", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    const marker = raw("editor.unsaved");
    expect(bodyText()).not.toContain(marker);
    type(ta, `${ARCH_TEXT}x`);
    expect(bodyText()).toContain(marker);
    type(ta, ARCH_TEXT);
    expect(bodyText()).not.toContain(marker);
  });

  it("AC-8 EC-14 a CRLF document shows no unsaved marker on opening Edit", async () => {
    startServer({ docs: { [ARCH_PATH]: mk(ARCH_PATH, "a\r\nb\r\n") } });
    renderView();
    await openEditor();
    expect(bodyText()).not.toContain(raw("editor.unsaved"));
  });

  it("AC-9 Save sends PUT /repos/:id/context/file with path, content and the loaded content_hash", async () => {
    const srv = startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Changed\n");
    fireEvent.click(got(saveBtn()));
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]?.body).toEqual({ path: ARCH_PATH, content: "# Changed\n", expected_hash: HASH_A });
  });

  it("AC-9 the Save button reads Saving… until the response arrives", async () => {
    startServer({ put: () => new Promise<Reply>(() => {}) });
    renderView();
    const ta = await openEditor();
    type(ta, "# Changed\n");
    fireEvent.click(got(saveBtn()));
    await waitFor(() => expect(got(saveBtn())).toHaveTextContent(raw("editor.saving")));
  });

  it("AC-10 a successful save switches to Preview with the saved text and shows the success toast", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Brand New\n\nSaved body.\n");
    fireEvent.click(got(saveBtn()));
    expect(await see(() => screen.queryByRole("heading", { name: "Brand New" }))).toBeInTheDocument();
    expect(editor()).toBeNull();
    expect(got(previewBtn())).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(bodyText()).toContain(raw("editor.saved")));
    expect(bodyText()).not.toContain(raw("editor.unsaved"));
  });

  it("AC-12 Cancel discards the draft and shows the loaded text in Preview", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Discarded\n");
    fireEvent.click(got(cancelBtn()));
    expect(await see(() => screen.queryByRole("heading", { name: "Architecture" }))).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Discarded" })).toBeNull();
    expect(editor()).toBeNull();
    fireEvent.click(got(editBtn()));
    expect(((await see(editor)) as HTMLTextAreaElement).value).toBe(ARCH_TEXT);
  });

  it("AC-12 Cancel on a CRLF document leaves no unsaved marker", async () => {
    startServer({ docs: { [ARCH_PATH]: mk(ARCH_PATH, "# Title\r\n\r\nBody\r\n") } });
    renderView();
    const ta = await openEditor();
    type(ta, "changed");
    fireEvent.click(got(cancelBtn()));
    await see(() => screen.queryByRole("heading", { name: "Title" }));
    expect(bodyText()).not.toContain(raw("editor.unsaved"));
  });

  it("AC-13 a draft over 65,536 UTF-8 bytes shows the size message next to Save; one at the limit does not", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "é".repeat(32768));
    expect(tmplRx("editor.tooLarge").test(bodyText())).toBe(false);
    type(ta, "é".repeat(32769));
    expect(tmplRx("editor.tooLarge").test(bodyText())).toBe(true);
    expect(got(saveBtn())).toBeDisabled();
  });
});

const ERROR_CASES = [
  { label: "400 invalid_context_path", status: 400, code: "invalid_context_path" },
  { label: "404 context_doc_not_found", status: 404, code: "context_doc_not_found" },
  { label: "400 context_doc_too_large", status: 400, code: "context_doc_too_large" },
  { label: "400 context_doc_not_editable", status: 400, code: "context_doc_not_editable" },
  { label: "400 invalid_context_content", status: 400, code: "invalid_context_content" },
  { label: "500 context_doc_write_failed", status: 500, code: "context_doc_write_failed" },
  { label: "422 validation_error", status: 422, code: "validation_error", generic: true },
  { label: "500 unknown code", status: 500, code: "boom", generic: true },
];

describe("ProjectContextView save errors", () => {
  it.each(ERROR_CASES)("AC-14 save failing with $label keeps the draft and shows exactly one mapped toast", async (c) => {
    startServer({ put: () => ({ status: c.status, body: { error: { code: c.code, message: "RAW-SERVER-MSG" } } }) });
    renderView();
    const ta = await openEditor();
    type(ta, "# My draft\n");
    fireEvent.click(got(saveBtn()));
    const key = c.generic ? "editor.saveError.generic" : `editor.saveError.${c.code}`;
    await waitFor(() => expect(bodyText()).toContain(raw(key)));
    expect(dismissCount()).toBe(1);
    expect(bodyText()).not.toContain("RAW-SERVER-MSG");
    expect((editor() as HTMLTextAreaElement).value).toBe("# My draft\n");
    expect(got(editBtn())).toHaveAttribute("aria-pressed", "true");
  });

  it("AC-14 EC-23 a network error keeps the draft, shows one generic toast and Save stays retryable", async () => {
    startServer({
      put: () => {
        throw new TypeError("network down");
      },
    });
    renderView();
    const ta = await openEditor();
    type(ta, "# Offline draft\n");
    fireEvent.click(got(saveBtn()));
    await waitFor(() => expect(bodyText()).toContain(raw("editor.saveError.generic")));
    expect(dismissCount()).toBe(1);
    expect((editor() as HTMLTextAreaElement).value).toBe("# Offline draft\n");
    expect(got(saveBtn())).toBeEnabled();
  });

  it("AC-15 EC-1 a 409 context_doc_conflict keeps the draft, shows no toast and an inline banner with two actions", async () => {
    startServer({ put: () => ({ status: 409, body: { error: { code: "context_doc_conflict", message: "RAW-CONFLICT" } } }) });
    renderView();
    const ta = await openEditor();
    type(ta, "# Mine\n");
    fireEvent.click(got(saveBtn()));
    await waitFor(() => expect(bodyText()).toContain(raw("editor.conflict")));
    expect(dismissCount()).toBe(0);
    expect(bodyText()).not.toContain("RAW-CONFLICT");
    expect((editor() as HTMLTextAreaElement).value).toBe("# Mine\n");
    const reload = got(screen.queryByRole("button", { name: raw("editor.reloadLatest") }));
    got(screen.queryByRole("button", { name: raw("editor.copyMyText") }));
    let banner: HTMLElement | null = reload.parentElement;
    while (banner && !banner.textContent?.includes(raw("editor.conflict"))) banner = banner.parentElement;
    expect(banner).not.toBeNull();
    expect(banner!.querySelectorAll("button")).toHaveLength(2);
  });

  it("AC-15 Copy my text copies the draft to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    startServer({ put: () => ({ status: 409, body: { error: { code: "context_doc_conflict", message: "x" } } }) });
    renderView();
    const ta = await openEditor();
    type(ta, "# Mine to copy\n");
    fireEvent.click(got(saveBtn()));
    fireEvent.click(await see(() => screen.queryByRole("button", { name: raw("editor.copyMyText") })));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("# Mine to copy\n"));
  });

  it("AC-15 Reload latest asks for confirmation, then discards the draft and refetches the document", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const srv = startServer({ put: () => ({ status: 409, body: { error: { code: "context_doc_conflict", message: "x" } } }) });
    renderView();
    const ta = await openEditor();
    type(ta, "# Mine\n");
    fireEvent.click(got(saveBtn()));
    const fileGets = srv.count(`/repos/${REPO}/context/file`);
    fireEvent.click(await see(() => screen.queryByRole("button", { name: raw("editor.reloadLatest") })));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(srv.count(`/repos/${REPO}/context/file`)).toBe(fileGets + 1));
    await waitFor(() => expect(bodyText()).not.toContain(raw("editor.conflict")));
    expect(bodyText()).not.toContain(raw("editor.unsaved"));
  });

  it("AC-15 declining the Reload latest confirmation keeps the draft and the banner", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const srv = startServer({ put: () => ({ status: 409, body: { error: { code: "context_doc_conflict", message: "x" } } }) });
    renderView();
    const ta = await openEditor();
    type(ta, "# Mine\n");
    fireEvent.click(got(saveBtn()));
    const fileGets = srv.count(`/repos/${REPO}/context/file`);
    fireEvent.click(await see(() => screen.queryByRole("button", { name: raw("editor.reloadLatest") })));
    expect(srv.count(`/repos/${REPO}/context/file`)).toBe(fileGets);
    expect((editor() as HTMLTextAreaElement).value).toBe("# Mine\n");
    expect(bodyText()).toContain(raw("editor.conflict"));
  });
});

describe("ProjectContextView unsaved-draft guards", () => {
  it("AC-2 AC-16 selecting another document with a pristine editor asks for no confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    startServer();
    renderView();
    await openEditor();
    fireEvent.click(got(screen.queryByText("public-api.md")));
    await see(() => screen.queryByRole("heading", { name: "Public API" }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("AC-16 EC-15 declining the confirmation when selecting another document keeps the draft and the document", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Keep me\n");
    fireEvent.click(got(screen.queryByText("public-api.md")));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0]?.[0])).toMatch(tmplRx("editor.discardConfirm"));
    expect((editor() as HTMLTextAreaElement).value).toBe("# Keep me\n");
    expect(screen.queryByRole("heading", { name: "Public API" })).toBeNull();
  });

  it("AC-16 confirming switches to the other document in Preview and drops the draft", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Drop me\n");
    fireEvent.click(got(screen.queryByText("public-api.md")));
    expect(await see(() => screen.queryByRole("heading", { name: "Public API" }))).toBeInTheDocument();
    expect(editor()).toBeNull();
    expect(bodyText()).not.toContain(raw("editor.unsaved"));
  });

  it("AC-16 declining the confirmation on Refresh keeps the draft and refetches nothing", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const srv = startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Keep me\n");
    const lists = srv.count(`/repos/${REPO}/context`);
    fireEvent.click(got(screen.queryByRole("button", { name: /refresh/i })));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(srv.count(`/repos/${REPO}/context`)).toBe(lists);
    expect((editor() as HTMLTextAreaElement).value).toBe("# Keep me\n");
  });

  it("AC-16 confirming Refresh with a draft refetches the list", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const srv = startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Drop me\n");
    const lists = srv.count(`/repos/${REPO}/context`);
    fireEvent.click(got(screen.queryByRole("button", { name: /refresh/i })));
    await waitFor(() => expect(srv.count(`/repos/${REPO}/context`)).toBe(lists + 1));
  });

  it("AC-17 EC-16 a beforeunload listener is registered only while the draft is dirty", async () => {
    startServer();
    renderView();
    const adds = vi.spyOn(window, "addEventListener");
    const removes = vi.spyOn(window, "removeEventListener");
    const active = () =>
      adds.mock.calls.filter((c) => c[0] === "beforeunload").length -
      removes.mock.calls.filter((c) => c[0] === "beforeunload").length;
    const ta = await openEditor();
    expect(active()).toBe(0);
    type(ta, `${ARCH_TEXT}x`);
    await waitFor(() => expect(active()).toBe(1));
    fireEvent.click(got(cancelBtn()));
    await waitFor(() => expect(active()).toBe(0));
  });

  it("AC-18 EC-12 switching to Preview with a draft renders the sanitised draft and keeps it for Edit", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    const draft = "<script>alert(2)</script>\n\nDraft paragraph here.\n";
    type(ta, draft);
    fireEvent.click(got(previewBtn()));
    expect(await see(() => screen.queryByText("Draft paragraph here."))).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect(bodyText()).not.toContain("alert(2)");
    expect(bodyText()).not.toContain("<script>");
    fireEvent.click(got(editBtn()));
    expect(((await see(editor)) as HTMLTextAreaElement).value).toBe(draft);
  });

  it("AC-19 toggle, editor, Save and Cancel are native keyboard-focusable controls with accessible names", async () => {
    startServer();
    renderView();
    const ta = await openEditor();
    type(ta, `${ARCH_TEXT}x`);
    for (const el of [got(previewBtn()), got(editBtn()), got(saveBtn()), got(cancelBtn())]) {
      expect(el.tagName).toBe("BUTTON");
      expect(el).not.toHaveAttribute("tabindex", "-1");
    }
    expect(ta).not.toHaveAttribute("tabindex", "-1");
    expect(ta).toHaveAccessibleName(new RegExp(esc(ARCH_PATH)));
    // Space/Enter on a focused native button fires click: activating Cancel from the keyboard leaves Edit.
    got(cancelBtn()).focus();
    expect(document.activeElement).toBe(got(cancelBtn()));
    fireEvent.click(got(cancelBtn()));
    await see(() => screen.queryByRole("heading", { name: "Architecture" }));
  });
});

describe("ProjectContextView save shortcut", () => {
  it.each([
    { label: "Ctrl+S", init: { key: "s", ctrlKey: true } },
    { label: "Cmd+S", init: { key: "s", metaKey: true } },
  ])("AC-20 $label in the editor prevents the browser dialog and saves once", async ({ init }) => {
    const srv = startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Via shortcut\n");
    const notPrevented = fireEvent.keyDown(ta, init);
    expect(notPrevented).toBe(false);
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    expect(srv.puts()[0]?.body).toEqual({ path: ARCH_PATH, content: "# Via shortcut\n", expected_hash: HASH_A });
  });

  it("AC-20 EC-3 a second shortcut press while a save is in flight sends no second request", async () => {
    const srv = startServer({ put: () => new Promise<Reply>(() => {}) });
    renderView();
    const ta = await openEditor();
    type(ta, "# Via shortcut\n");
    fireEvent.keyDown(ta, { key: "s", ctrlKey: true });
    await waitFor(() => expect(srv.puts()).toHaveLength(1));
    fireEvent.keyDown(ta, { key: "s", ctrlKey: true });
    fireEvent.click(got(saveBtn()));
    await new Promise((r) => setTimeout(r, 30));
    expect(srv.puts()).toHaveLength(1);
  });

  it("AC-20 the shortcut sends no request while Save is disabled (pristine draft)", async () => {
    const srv = startServer();
    renderView();
    const ta = await openEditor();
    fireEvent.keyDown(ta, { key: "s", ctrlKey: true });
    await new Promise((r) => setTimeout(r, 30));
    expect(srv.puts()).toHaveLength(0);
  });

  it("AC-20 Ctrl+S outside the editor does nothing (no document-level key listener)", async () => {
    const srv = startServer();
    renderView();
    const ta = await openEditor();
    type(ta, "# Dirty\n");
    const notPrevented = fireEvent.keyDown(document.body, { key: "s", ctrlKey: true });
    fireEvent.keyDown(got(saveBtn()), { key: "s", ctrlKey: true });
    await new Promise((r) => setTimeout(r, 30));
    expect(notPrevented).toBe(true);
    expect(srv.puts()).toHaveLength(0);
  });
});
