import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import React from "react";
import { screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { REPO, SHA, ui, state, coverage, sections, startServer, renderView, realOnboarding, type Json } from "./test-fixtures";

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
  usePathname: () => "/repos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/onboarding",
  useSearchParams: () => new URLSearchParams(),
}));
const mermaid = vi.hoisted(() => ({ fail: false }));
vi.mock("mermaid", () => ({
  default: {
    initialize: () => {},
    parse: async () => {
      if (mermaid.fail) throw new Error("mermaid exploded");
      return true;
    },
    render: async () => ({ svg: '<svg data-testid="diagram-svg"></svg>' }),
  },
}));

const URL_BASE = `https://github.com/acme/payments-api/blob/${SHA}`;
const clip = { writeText: vi.fn() };
function setClipboard(mode: "ok" | "reject" | "missing") {
  clip.writeText = vi.fn(async () => {
    if (mode === "reject") throw new DOMException("denied", "NotAllowedError");
  });
  Object.defineProperty(navigator, "clipboard", {
    value: mode === "missing" ? undefined : { writeText: clip.writeText },
    configurable: true,
  });
}
const linkByHref = (href: string) => screen.getAllByRole("link").find((a) => a.getAttribute("href") === href);
const copyButtons = (re: RegExp, not?: RegExp) =>
  screen.getAllByRole("button").filter((b) => re.test(b.getAttribute("aria-label") ?? b.textContent ?? "") && !(not && not.test(b.getAttribute("aria-label") ?? b.textContent ?? "")));

function getNavEntries(): HTMLElement[] {
  let nav: HTMLElement | null = null;
  try {
    nav = screen.getByRole("navigation", { name: /on this page/i });
  } catch {
    const label = screen.getByText(/on this page/i);
    nav = label.closest("nav") ?? label.parentElement;
  }
  return Array.from(nav!.querySelectorAll<HTMLElement>("button, a"));
}


beforeEach(() => {
  mermaid.fail = false;
  setClipboard("ok");
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("section nav + cards (AC-39, AC-40)", () => {
  it("AC-39 shows the ON THIS PAGE nav with five entries in section order", async () => {
    startServer();
    renderView();
    await ui.text(/Onboarding for/);
    const entries = getNavEntries();
    expect(entries).toHaveLength(5);
    entries.forEach((e) => expect(["BUTTON", "A"]).toContain(e.tagName)); // native controls: Enter activates them
    [/architecture/i, /critical/i, /run locally|how to run/i, /reading/i, /first tasks/i].forEach((re, i) =>
      expect(entries[i]!.textContent).toMatch(re),
    );
  });

  it("AC-39 activating an entry scrolls to the section, expands it and sets aria-current", async () => {
    startServer();
    const { container } = renderView();
    await ui.text(/Onboarding for/);
    const headers = () => Array.from(container.querySelectorAll<HTMLElement>("button[aria-expanded]"));
    fireEvent.click(headers()[2]!); // collapse "run locally"
    expect(headers()[2]!).toHaveAttribute("aria-expanded", "false");
    const entry = getNavEntries()[2]!;
    fireEvent.click(entry);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(headers()[2]!).toHaveAttribute("aria-expanded", "true");
    const current = getNavEntries().map((e) => e.getAttribute("aria-current"));
    expect(current[2]).toBeTruthy();
    expect(current[2]).not.toBe("false");
    current.forEach((c, i) => i !== 2 && expect(!c || c === "false").toBe(true));
  });

  it("AC-40 each card header is a button with aria-expanded, expanded by default, toggled by click", async () => {
    startServer();
    const { container } = renderView();
    await ui.text(/Onboarding for/);
    const heads = Array.from(container.querySelectorAll<HTMLElement>("button[aria-expanded]"));
    expect(heads).toHaveLength(5);
    heads.forEach((h) => {
      expect(h.tagName).toBe("BUTTON"); // native button => Enter and Space activate it in a browser
      expect(h).toHaveAttribute("aria-expanded", "true");
    });
    fireEvent.click(heads[0]!);
    expect(heads[0]!).toHaveAttribute("aria-expanded", "false");
    const body = screen.queryByText(/The API layer talks to the store/);
    if (body) expect(body).not.toBeVisible();
    fireEvent.click(heads[0]!);
    expect(heads[0]!).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/The API layer talks to the store/)).toBeVisible();
  });

  it("AC-40 the collapsed state is not persisted across remounts", async () => {
    startServer();
    const first = renderView();
    await ui.text(/Onboarding for/);
    fireEvent.click(first.container.querySelectorAll<HTMLElement>("button[aria-expanded]")[1]!);
    first.unmount();
    const second = renderView();
    await ui.text(/Onboarding for/);
    second.container.querySelectorAll("button[aria-expanded]").forEach((h) => expect(h).toHaveAttribute("aria-expanded", "true"));
  });
});

describe("Open / Copy path (AC-41, EC-17)", () => {
  it("AC-41 Open links to the GitHub blob pinned to index_sha, URL-encoded, in a new tab with noopener noreferrer", async () => {
    const secs = sections({ 1: { items: [
      { id: "c0", path: "src/server.ts", explanation: "Boots the HTTP server" },
      { id: "c1", path: "src/my dir/router file.ts", explanation: null },
    ] } });
    startServer({ get: () => ({ body: state({ secs }) }) });
    renderView();
    await ui.text(/Onboarding for/);
    const plain = linkByHref(`${URL_BASE}/src/server.ts`);
    const encoded = linkByHref(`${URL_BASE}/src/my%20dir/router%20file.ts`);
    expect(plain).toBeDefined();
    expect(encoded).toBeDefined();
    for (const a of [plain!, encoded!]) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a.getAttribute("rel")).toMatch(/noopener/);
      expect(a.getAttribute("rel")).toMatch(/noreferrer/);
      expect(a.getAttribute("aria-label") ?? a.textContent).toMatch(/open/i);
    }
    // S13: reading-path rows are plain text, no Open link
    expect(linkByHref(`${URL_BASE}/src/index.ts`)).toBeUndefined();
  });

  it("EC-17 (AC-41) with a null index_sha Open becomes Copy path and copies the path", async () => {
    const body = state({ cov: coverage({ index_sha: null }) }) as { tour: { index_sha: string | null } };
    body.tour.index_sha = null;
    startServer({ get: () => ({ body }) });
    renderView();
    await ui.text(/Onboarding for/);
    expect(screen.getAllByRole("link").filter((a) => /github\.com\/.*\/blob\//.test(a.getAttribute("href") ?? ""))).toHaveLength(0);
    const btns = copyButtons(/copy path/i);
    expect(btns.length).toBeGreaterThan(0);
    fireEvent.click(btns[0]!);
    await waitFor(() => expect(clip.writeText).toHaveBeenCalledWith("src/server.ts"));
  });
});

describe("copy controls (AC-42, AC-43, EC-22)", () => {
  it("AC-42 copying a run step writes only the command (no # comment) and shows a confirmation", async () => {
    startServer();
    renderView();
    await ui.text(/Onboarding for/);
    const btns = copyButtons(/copy/i, /path|share/i);
    expect(btns.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(btns[0]!);
    await waitFor(() => expect(clip.writeText).toHaveBeenCalledWith("pnpm install"));
    expect(clip.writeText).not.toHaveBeenCalledWith(expect.stringContaining("#"));
    expect((await ui.texts(/^MSG (copied|shareCopied)$/)).length).toBeGreaterThan(0);
  });

  it("EC-22 (AC-42) a rejecting clipboard shows onboarding.copyFailed and does not throw", async () => {
    setClipboard("reject");
    startServer();
    renderView();
    await ui.text(/Onboarding for/);
    fireEvent.click(copyButtons(/copy/i, /path|share/i)[0]!);
    expect((await ui.texts("MSG copyFailed")).length).toBeGreaterThan(0);
    expect(screen.getByText(/Onboarding for/)).toBeInTheDocument();
  });

  it("EC-22 (AC-42) a missing clipboard API shows onboarding.copyFailed", async () => {
    setClipboard("missing");
    startServer();
    renderView();
    await ui.text(/Onboarding for/);
    fireEvent.click(copyButtons(/copy/i, /path|share/i)[0]!);
    expect((await ui.texts("MSG copyFailed")).length).toBeGreaterThan(0);
  });

  it("AC-43 Share link copies <origin>/repos/<repoId>/onboarding, confirms, and makes no server call", async () => {
    const api = startServer();
    renderView();
    await ui.text(/Onboarding for/);
    const before = api.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /share link/i }));
    await waitFor(() => expect(clip.writeText).toHaveBeenCalledWith(`${window.location.origin}/repos/${REPO}/onboarding`));
    expect((await ui.texts(/^MSG (copied|shareCopied)$/)).length).toBeGreaterThan(0);
    expect(api.calls.length).toBe(before);
  });

  it("EC-22 (AC-43) a failing Share link copy shows onboarding.copyFailed", async () => {
    setClipboard("reject");
    startServer();
    renderView();
    await ui.text(/Onboarding for/);
    fireEvent.click(screen.getByRole("button", { name: /share link/i }));
    expect((await ui.texts("MSG copyFailed")).length).toBeGreaterThan(0);
  });
});

describe("untrusted content (AC-54)", () => {
  it("AC-54 raw HTML and javascript: links in LLM Markdown never reach the DOM", async () => {
    const md = "Intro text\n\n<script>window.__pwned = 1</script>\n\n<img src=x onerror=\"window.__pwned = 2\">\n\n[click](javascript:alert(1))\n\nSafe paragraph";
    startServer({ get: () => ({ body: state({ secs: sections({}, md) }) }) });
    const { container } = renderView();
    expect(await ui.text(/Safe paragraph/)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img[onerror], [onerror]")).toBeNull();
    expect(container.innerHTML).not.toMatch(/javascript:/i);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("AC-54 explanations, titles and statements are rendered as text, not parsed as HTML", async () => {
    const secs = sections({
      0: { statements: [{ type: "stack", text: "<i>fancy</i> stack", evidence: ["file:package.json"] }] },
      1: { items: [{ id: "c0", path: "src/server.ts", explanation: "<b>bold</b> claim" }] },
      4: { items: [{ title: "<u>Title</u>", description: "<script>x</script> desc", kind: "read", evidence: ["file:src/server.ts"], paths: ["src/server.ts"] }] },
    });
    startServer({ get: () => ({ body: state({ secs }) }) });
    const { container } = renderView();
    expect(await ui.text("<b>bold</b> claim")).toBeInTheDocument();
    expect(screen.getByText("<i>fancy</i> stack")).toBeInTheDocument();
    expect(screen.getByText("<u>Title</u>")).toBeInTheDocument();
    expect(container.querySelector("b, i, u, script")).toBeNull();
  });
});

describe("strings and a11y (AC-55)", () => {
  it("AC-55 all strings the view needs live in messages/en/onboarding.json (old keys replaced)", () => {
    const get = (path: string) => path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], realOnboarding);
    for (const key of [
      "copyFailed", "copied", "shareCopied", "regenerating", "regenerate", "stale", "notCloned", "indexNotReady",
      "loadError.title", "generate.cta", "unavailable.no_run_facts", "error.llm_timeout",
      "coverage.indexCapped", "coverage.indexUnknown", "coverage.pageRankOnly", "coverage.newerCheckout", "coverage.llmFailed", "coverage.snapshotChanged",
    ]) {
      expect(get(key), `onboarding.${key}`).toEqual(expect.any(String));
    }
    expect(realOnboarding).not.toHaveProperty("sectionCount");
  });

  it("AC-55 every button and link has an accessible name and is keyboard-reachable", async () => {
    startServer();
    const { container } = renderView();
    await ui.text(/Onboarding for/);
    const controls = Array.from(container.querySelectorAll<HTMLElement>("button, a[href]"));
    expect(controls.length).toBeGreaterThan(10);
    for (const el of controls) {
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? el.getAttribute("title") ?? "").trim();
      expect(name, el.outerHTML).not.toBe("");
      expect(el.getAttribute("tabindex")).not.toBe("-1");
    }
  });

  it("AC-55 a long path is shown with the full path in title", async () => {
    const long = "packages/server/src/modules/onboarding/domain/a-very-long-directory-name/another-quite-long-segment/file-name.ts";
    const secs = sections({ 1: { items: [{ id: "c0", path: long, explanation: null }] } });
    startServer({ get: () => ({ body: state({ secs }) }) });
    const { container } = renderView();
    await ui.text(/Onboarding for/);
    expect(container.querySelector(`[title="${long}"]`)).not.toBeNull();
  });
});
