import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { SpecFile } from "@devdigest/shared";
import { ApiError } from "@/lib/api";
import { notify } from "@/lib/toast";
import { useDocumentEditor } from "./useDocumentEditor";

const mutate = vi.fn();
let isPending = false;

vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("@/lib/hooks/context", () => ({ useSaveContextDocument: () => ({ mutate, isPending }) }));

const HASH = "a".repeat(64);
const doc: SpecFile = {
  path: "docs/a.md",
  type: "docs",
  tokens: 1,
  too_large: false,
  excerpt: "",
  content: "hello\r\nworld",
  content_hash: HASH,
} as SpecFile;

function setup(d: SpecFile | undefined = doc) {
  const refetch = vi.fn();
  const hook = renderHook(() => useDocumentEditor({ repoId: "r1", doc: d, refetch }));
  return { ...hook, refetch };
}

beforeEach(() => {
  mutate.mockReset();
  isPending = false;
});
afterEach(() => vi.restoreAllMocks());

describe("useDocumentEditor", () => {
  it("CRLF document is not dirty after entering edit", () => {
    const { result } = setup();
    act(() => result.current.enterEdit());
    expect(result.current.mode).toBe("edit");
    expect(result.current.isDirty).toBe(false);
    expect(result.current.canSave).toBe(false);
  });

  it("cannot enter edit without a hash", () => {
    const { result } = setup({ ...doc, content_hash: null });
    expect(result.current.canEdit).toBe(false);
    act(() => result.current.enterEdit());
    expect(result.current.mode).toBe("preview");
  });

  it("keeps the draft when switching to preview and drops it on cancel", () => {
    const { result } = setup();
    act(() => result.current.enterEdit());
    act(() => result.current.change("new"));
    act(() => result.current.enterPreview());
    expect(result.current.draft).toBe("new");
    expect(result.current.isDirty).toBe(true);
    act(() => result.current.cancel());
    expect(result.current.draft).toBeNull();
  });

  it("flags a draft over the byte limit and blocks save", () => {
    const { result } = setup();
    act(() => result.current.enterEdit());
    act(() => result.current.change("x".repeat(65537)));
    expect(result.current.isTooLarge).toBe(true);
    expect(result.current.canSave).toBe(false);
  });

  it("save sends path, draft and expected hash; success resets and toasts", () => {
    const success = vi.spyOn(notify, "success").mockImplementation(() => {});
    const { result } = setup();
    act(() => result.current.enterEdit());
    act(() => result.current.change("new"));
    act(() => result.current.save());
    expect(mutate.mock.calls[0]![0]).toEqual({ path: "docs/a.md", content: "new", expectedHash: HASH });
    act(() => mutate.mock.calls[0]![1].onSuccess());
    expect(result.current.mode).toBe("preview");
    expect(result.current.draft).toBeNull();
    expect(success).toHaveBeenCalledWith("editor.saved");
  });

  it("409 conflict sets the flag without a toast; other errors toast once", () => {
    const error = vi.spyOn(notify, "error").mockImplementation(() => {});
    const { result } = setup();
    act(() => result.current.enterEdit());
    act(() => result.current.change("new"));
    act(() => result.current.save());
    act(() => mutate.mock.calls[0]![1].onError(new ApiError("c", 409, "context_doc_conflict")));
    expect(result.current.conflict).toBe(true);
    expect(error).not.toHaveBeenCalled();
    act(() => result.current.save());
    act(() => mutate.mock.calls[1]![1].onError(new ApiError("x", 500, "context_doc_write_failed")));
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith("editor.saveError.context_doc_write_failed");
    expect(result.current.draft).toBe("new");
  });

  it("Ctrl+S saves and prevents default", () => {
    const { result } = setup();
    act(() => result.current.enterEdit());
    act(() => result.current.change("new"));
    const preventDefault = vi.fn();
    act(() =>
      result.current.handleEditorKeyDown({ key: "s", ctrlKey: true, metaKey: false, altKey: false, preventDefault } as never),
    );
    expect(preventDefault).toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it("confirmDiscard only asks when dirty; reloadLatest refetches on confirm", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { result, refetch } = setup();
    expect(result.current.confirmDiscard()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    act(() => result.current.enterEdit());
    act(() => result.current.change("new"));
    expect(result.current.confirmDiscard()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    act(() => result.current.reloadLatest());
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(result.current.draft).toBeNull();
  });

  it("registers beforeunload only while dirty", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const count = (spy: typeof add) => spy.mock.calls.filter((c) => c[0] === "beforeunload").length;
    const { result } = setup();
    act(() => result.current.enterEdit());
    expect(count(add)).toBe(0);
    act(() => result.current.change("new"));
    expect(count(add)).toBe(1);
    act(() => result.current.cancel());
    expect(count(remove)).toBe(1);
  });
});
