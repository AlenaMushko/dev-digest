import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { renderHook, waitFor, act, cleanup } from "@testing-library/react";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCiExport, useCiExportZip, useCiPreview, useCiRuns, useCiSync, useCiUpdate, useAgentCi, useCiPreflight } from "./ci";

const fetchMock = vi.fn();
const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, children);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), method: (init as RequestInit | undefined)?.method ?? "GET", body: (init as RequestInit | undefined)?.body ? JSON.parse(String((init as RequestInit).body)) : undefined }));
const syncStatus = { status: "idle", last_success_at: null, last_error_at: null, reset_at: null, error_code: null };

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => json({}));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Export-to-CI request bodies (AC-22)", () => {
  const input = { repo: "acme/widgets", triggers: ["opened", "reopened"], post_as: "pr_comment" as const, base: "main" };

  it("AC-22: preview sends the selected triggers explicitly", async () => {
    fetchMock.mockImplementation(async () => json({ files: [], fingerprint: "x", workflow_format_version: 1, obsolete_paths: [] }));
    renderHook(() => useCiPreview("ag1", input), { wrapper });
    await waitFor(() => expect(calls().some((c) => c.url.endsWith("/agents/ag1/export-ci/preview"))).toBe(true));
    const c = calls().find((x) => x.url.endsWith("/export-ci/preview"))!;
    expect(c.method).toBe("POST");
    expect(c.body.triggers).toEqual(["opened", "reopened"]);
    expect(c.body.post_as).toBe("pr_comment");
  });

  it("AC-22: export and ZIP send the selected triggers explicitly", async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url).endsWith("/zip") ? new Response(new Blob(["z"]), { headers: { "content-type": "application/zip" } }) : json({ installation: {}, files: [], pr_url: null, pr_number: null, fingerprint: "x", deleted_paths: [] })));
    const exp = renderHook(() => useCiExport("ag1"), { wrapper });
    await act(async () => { await exp.result.current.mutateAsync(input); });
    const zip = renderHook(() => useCiExportZip("ag1"), { wrapper });
    await act(async () => { await zip.result.current.mutateAsync(input); });
    const byUrl = (suffix: string) => calls().find((c) => c.url.endsWith(suffix))!;
    expect(byUrl("/agents/ag1/export-ci").body.triggers).toEqual(["opened", "reopened"]);
    expect(byUrl("/agents/ag1/export-ci/zip").body.triggers).toEqual(["opened", "reopened"]);
  });

  it("AC-22: triggers are sent even when the caller leaves them out (explicit default, never omitted)", async () => {
    fetchMock.mockImplementation(async () => json({ files: [], fingerprint: "x", workflow_format_version: 1, obsolete_paths: [] }));
    renderHook(() => useCiPreview("ag1", { repo: "acme/widgets" }), { wrapper });
    await waitFor(() => expect(calls().length).toBeGreaterThan(0));
    expect(Array.isArray(calls()[0]!.body.triggers)).toBe(true);
    expect(calls()[0]!.body.triggers.length).toBeGreaterThan(0);
  });

  it("AC-22: an empty trigger selection is sent as-is, never replaced by a default", async () => {
    fetchMock.mockImplementation(async () => json({ files: [], fingerprint: "x", workflow_format_version: 1, obsolete_paths: [] }));
    renderHook(() => useCiPreview("ag1", { repo: "acme/widgets", triggers: [] }), { wrapper });
    await waitFor(() => expect(calls().length).toBeGreaterThan(0));
    expect(calls()[0]!.body.triggers).toEqual([]);
  });

  it("AC-22: a changed trigger set issues a new preview request with the new triggers", async () => {
    fetchMock.mockImplementation(async () => json({ files: [], fingerprint: "x", workflow_format_version: 1, obsolete_paths: [] }));
    const { rerender } = renderHook(({ t }) => useCiPreview("ag1", { repo: "acme/widgets", triggers: t }), { wrapper, initialProps: { t: ["opened"] } });
    await waitFor(() => expect(calls()).toHaveLength(1));
    rerender({ t: ["opened", "reopened"] });
    await waitFor(() => expect(calls()).toHaveLength(2));
    expect(calls()[1]!.body.triggers).toEqual(["opened", "reopened"]);
  });
});

describe("Export-to-CI data hooks", () => {
  it("AC-22: preflight and the agent overview use the documented routes", async () => {
    renderHook(() => useCiPreflight("ag1", { repo: "acme/widgets", triggers: ["opened"] }), { wrapper });
    renderHook(() => useAgentCi("ag1"), { wrapper });
    await waitFor(() => expect(calls().length).toBeGreaterThanOrEqual(2));
    expect(calls().map((c) => `${c.method} ${c.url.replace(/^https?:\/\/[^/]+/, "")}`)).toEqual(expect.arrayContaining(["POST /agents/ag1/ci/preflight", "GET /agents/ag1/ci"]));
  });

  it("AC-22: no request is made while the agent id or the input is missing (and one is made once both are present)", async () => {
    renderHook(() => useCiPreview(null, { repo: "a/b", triggers: ["opened"] }), { wrapper });
    renderHook(() => useCiPreview("ag1", null), { wrapper });
    renderHook(() => useAgentCi(undefined), { wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(async () => json({ files: [], fingerprint: "x", workflow_format_version: 1, obsolete_paths: [] }));
    renderHook(() => useCiPreview("ag1", { repo: "a/b", triggers: ["opened"] }), { wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("AC-22: ZIP export resolves to a Blob", async () => {
    fetchMock.mockImplementation(async () => new Response(new Blob(["zipbytes"]), { headers: { "content-type": "application/zip" } }));
    const { result } = renderHook(() => useCiExportZip("ag1"), { wrapper });
    let blob: Blob | undefined;
    await act(async () => { blob = await result.current.mutateAsync({ repo: "acme/widgets", triggers: ["opened"] }); });
    expect(blob).toBeInstanceOf(Blob);
  });

  it("AC-22: Update CI config posts to /agents/:id/ci/update", async () => {
    fetchMock.mockImplementation(async () => json({ results: [], updated: 0, total: 0 }));
    const { result } = renderHook(() => useCiUpdate("ag1"), { wrapper });
    await act(async () => { await result.current.mutateAsync(); });
    expect(calls()[0]).toMatchObject({ method: "POST" });
    expect(calls()[0]!.url).toMatch(/\/agents\/ag1\/ci\/update$/);
  });

  it("AC-22: runs are fetched newest first with a keyset cursor taken from the last row of the previous page", async () => {
    const row = (i: number) => ({ id: `id-${i}`, ran_at: `2026-12-17T10:00:0${i}Z` });
    const page1 = Array.from({ length: 50 }, (_, i) => row(9 - (i % 10)));
    fetchMock.mockImplementationOnce(async () => json(page1)).mockImplementation(async () => json([]));
    const { result } = renderHook(() => useCiRuns(), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    await act(async () => { await result.current.fetchNextPage(); });
    const second = calls()[1]!.url;
    const last = page1[page1.length - 1]!;
    expect(decodeURIComponent(second)).toContain(`before=${last.ran_at}|${last.id}`);
  });
});

describe("sync polling (AC-83)", () => {
  const visibility = (state: "visible" | "hidden") => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  afterEach(() => visibility("visible"));

  it("AC-83: while visible, requests a sync every 60 seconds", async () => {
    vi.useFakeTimers();
    visibility("visible");
    fetchMock.mockImplementation(async () => json(syncStatus));
    renderHook(() => useCiSync(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const syncPosts = () => calls().filter((c) => c.method === "POST" && c.url.endsWith("/ci/sync")).length;
    const before = syncPosts();
    await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
    expect(syncPosts()).toBe(before);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(syncPosts()).toBe(before + 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(syncPosts()).toBe(before + 2);
  });

  it("AC-83: requests no sync while the page is hidden, and resumes when it is visible again", async () => {
    vi.useFakeTimers();
    visibility("visible");
    fetchMock.mockImplementation(async () => json(syncStatus));
    renderHook(() => useCiSync(), { wrapper });
    const syncPosts = () => calls().filter((c) => c.method === "POST" && c.url.endsWith("/ci/sync")).length;
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    const polled = syncPosts();
    expect(polled).toBeGreaterThan(0);
    visibility("hidden");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(180_000); });
    expect(syncPosts()).toBe(polled);
    visibility("visible");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(61_000); });
    expect(syncPosts()).toBeGreaterThan(polled);
  });

  it("AC-83: stops polling after unmount", async () => {
    vi.useFakeTimers();
    visibility("visible");
    fetchMock.mockImplementation(async () => json(syncStatus));
    const { unmount } = renderHook(() => useCiSync(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(calls().filter((c) => c.method === "POST" && c.url.endsWith("/ci/sync")).length).toBeGreaterThan(0);
    unmount();
    const n = fetchMock.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect(fetchMock.mock.calls.length).toBe(n);
  });

  it("AC-83: never starts a second request while one is in progress", async () => {
    vi.useFakeTimers();
    visibility("visible");
    let release!: () => void;
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === "POST" ? new Promise<Response>((res) => { release = () => res(json({ ...syncStatus, status: "in_progress" })); }) : Promise.resolve(json({ ...syncStatus, status: "in_progress" })),
    );
    renderHook(() => useCiSync(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(185_000); });
    expect(calls().filter((c) => c.method === "POST" && c.url.endsWith("/ci/sync")).length).toBe(1);
    release?.();
  });
});
