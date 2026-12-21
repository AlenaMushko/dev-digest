# Plan: Project Context — edit an existing document (Preview | Edit)
Plan for: project-context-edit
Spec: specs/project-context/project-context-edit/spec.md
Created: 2026-12-09
Status: approved
Mode: standard
Execution: single-agent — (a) two independent backend/ui tracks with non-overlapping files: yes; (b) > 6 tasks: yes (7); (c) wall-clock priority over tokens: not stated by the user → not all criteria are met, so the default is single-agent (one implementer per track, tasks in wave order). Switch with `/run-plan ... mode:multi` (the waves below already have no ownership conflicts).
Arch plan review: required — contracts change (`*/src/vendor/shared/**`), a new write path in the security-critical `server/src/platform/contained-read.ts`, and the feature spans 2 packages (server, client).

## Goal
Add a `Preview | Edit` toggle, a plain-text editor and saving of an existing discovered `.md` document to the clone's working tree on the Project Context page, through a new `PUT /repos/:id/context/file` with version checking (`content_hash` / `expected_hash`), an atomic contained write and a per-path lock. After saving, the client caches are refreshed (list, tokens, "Used by", both Context tabs), and new reviews read the saved text.

## Non-goals
- Everything under the spec's `Non-goals` (creating/deleting/renaming documents, commit/push, editing from the Context tabs or the trace, an MCP tool, files > 64 KiB / non-UTF-8, "Overwrite anyway", intercepting app-shell navigation, preserving CRLF/BOM, a rich editor, LLM editing, changes to discovery/attachments/snapshot, a "modified locally" badge).
- No DB migrations, new tables or columns.
- `reviewer-core/`: no changes. `mcp/`: no changes, only `typecheck` to validate the additive contract.
- Out of scope per the brief: Resync does not refresh the context list; the docs adapter imports `DOC_DIRS`/`EXCLUDED_DIRS` from the module constants (a legacy onion violation, not touched); a live manual run with a real provider is the user's job.

## Requirements review
- **R1 (spec conflicts with locked F002 tests)** — spec §Dependencies 2: "`DocumentSource.readText` success result gains `hash`". The locked F002 tests check the exact result shape via `toEqual`: `server/test/contained-read-text.test.ts:30` (`readContainedText` → `{ ok: true, text }`) and `server/test/project-context-discovery.test.ts:81-82` (`FsDocumentSource.readText` → `{ ok: true, text }`). An extra `hash` field would break both. No AC requires `readText` specifically (AC-21 is about the route response). Decision D1 (needs user confirmation): `readText`/`readContainedText` stay byte-for-byte as they are, and the hash comes from a NEW port method `readTextVersioned` (no relock). The alternative is to follow the spec literally + relock 2 files, only with the user's explicit permission (`lock_tests.py --relock --by-user`).
- **R2** — Verification AC-1…AC-20 names `client ProjectContextView.test.tsx`; that file is locked (F002, `~/.claude/plans/project-context/runs/20261208-174515-8c3c/locked-tests.json`). New tests go into a NEW `ProjectContextView.edit.test.tsx`; the locked file is not edited. No contradiction between AC-1…AC-20 and the locked F002 test was found (the test does not wrap in `ToastProvider` — see R6; Refresh without a draft does not ask for confirmation — AC-16 is compatible with F002/AC-6).
- **R3** — AC-26 "contains `..`": a substring or a path segment? Assumption: `validateAttachPath` is reused (`server/src/modules/project-context/helpers.ts:32-37`, a `..` segment), as in GET; the Verification fixtures (`docs/../x.md`) pass under both readings.
- **R4** — the spec does not define the outcome when the re-read UNDER the lock (AC-24) fails. Assumption: `not_found` → 404 `context_doc_not_found` (as in EC-4); `too_large`/`unreadable` → 409 `context_doc_conflict` (the file changed after loading).
- **R5** — order of AC-28…AC-30 when several apply: check in the order AC-28 → AC-29 → AC-30 (as in §Dependencies).
- **R6** — `useToast()` throws without `ToastProvider` (`client/src/lib/toast.tsx:24-27`), while the locked F002 test renders `ProjectContextView` without one. So the feature's toasts go through the module-level `notify` (`client/src/lib/toast.tsx:34-39`), which is a no-op without a provider (D2).
- **R7** — codes not in AC-14 (413 from `bodyLimit` 1 MiB, 409 `repo_not_cloned`, 422 `validation_error`): fall back to `context.editor.saveError.generic`, one toast (the AC-14 fallback). 422 is explicitly generic in AC-14.
- **R8** — AC-27 is practically unreachable at the route level: discovery skips symlinks (`Dirent.isFile()`, `fs-document-source.ts:22`) → 404 first (AC-40). So AC-27 is proven by a contained-write unit test (as in Verification), and the service maps the adapter's `invalid_path` to 400 `invalid_context_path`.
- **R9 (insight vs code)** — `client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it" (update 2026-12-08) mentions `stripRawHtml` in `ProjectContextView/helpers.ts`; it does not exist in the code, the page uses `<Markdown skipHtml>` (`ProjectContextView.tsx:104`). Code outranks the entry: AC-18 renders the draft with the same `<Markdown skipHtml>`.

## Decisions
| # | Topic | Options | Recommended | Trade-offs & risks | Source |
|---|---|---|---|---|---|
| D1 | Where `content_hash` comes from | A: new port method `readTextVersioned` + `readContainedTextHashed`, `readText` unchanged · B: `readText` gets `hash` (literal spec) + relock of 2 locked tests | **A** (needs user confirmation) | A: no relock, the F002 lock stays intact; deviates only from the wording of §Dependencies, not from any AC. B: matches the spec text, but requires a relock by the user | R1; `server/test/contained-read-text.test.ts:30`; `server/test/project-context-discovery.test.ts:81-82` |
| D2 | Save toasts | `useToast()` · `notify` from `@/lib/toast` | **`notify`** | `useToast` would break all locked F002 tests (no provider); `notify` is a no-op in tests without a provider, so the new edit test wraps in `ToastProvider` | `client/src/lib/toast.tsx:24-39` |
| D3 | Where the contained write lives | in `server/src/platform/contained-read.ts` · a new `contained-write.ts` | **`contained-read.ts`** | The file is already in `scripts/agent/security-critical.json` → a full security review happens automatically; shared containment helpers. Downside: the file name says "read" | `scripts/agent/security-critical.json:6` |
| D4 | Plain-text editor | extend `Textarea` from `@devdigest/ui` with additive optional props · a raw `<textarea>` in the feature | **extend `Textarea`** | Convention "UI only from `@devdigest/ui`"; needs `ariaLabel`, `autoFocus`, `onKeyDown`; updating `/showcase` is mandatory | `client/AGENTS.md` (Conventions, Gotchas); `client/src/vendor/ui/kit/Textarea.tsx:4-38` |
| D5 | Lock AC-25 | a private Map in the service · a separate `KeyedLock` in the module | **`KeyedLock` (NEW `server/src/modules/project-context/keyed-lock.ts`), created as `private readonly lock = new KeyedLock()` in `ProjectContextService` (purely in-memory, no new required dep; existing tests build the service with `{repo,tokens,docs}`)** | Unit-testable on its own; the service is a container singleton (`server/src/platform/container.ts:163-170`), so the lock is shared across requests in one process (NFR-9) | spec AC-25, NFR-9 |
| D6 | Editor state and reset when the document changes | `key={selected}` on the subtree · a hook in the View + an explicit reset in the select/Refresh handlers | **hook in the View + reset in the handlers** | The confirmation (AC-16) is needed BEFORE the selection changes, so `dirty` must live in the View; reset in an event handler, not in an effect (frontend-architecture §10) | frontend-architecture §10 |
| D7 | "Reload latest" confirmation | a new key · reuse `context.editor.discardConfirm` | **`discardConfirm`** | Fewer keys; same meaning (discard the draft) | AC-15, AC-16 |

## Global constraints
- Contracts: two byte-identical copies (`server/src/vendor/shared`, `client/src/vendor/shared`), `scripts/check-contracts.sh`; changed only in Wave 0. The `index.ts` of both copies already has `export * from './contracts/project-context.js'` (`server/src/vendor/shared/index.ts:24`) — the new export is picked up without editing `index.ts`.
- Commands run from inside the package dir (pnpm: server, client; npm: reviewer-core, mcp); via `scripts/agent/with-env.sh`.
- No DB migrations; `server/src/db/**` is not touched.
- The working tree already contains uncommitted F002 changes in the contract files, `keys.ts`, `context.json`, `Showcase.tsx`, `container.ts` — the plan builds on top of the current state, nothing from F002 is to be reverted.
- Locked F002 tests (manifest `~/.claude/plans/project-context/runs/20261208-174515-8c3c/locked-tests.json`) — not edited and not in Files owned: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.test.tsx`, `server/test/contained-read-text.test.ts`, `server/test/project-context-discovery.test.ts`, `server/test/project-context.it.test.ts`, `server/test/project-context-run.it.test.ts`, `server/test/project-context-resolve.test.ts`, `server/test/trace-project-context-contract.test.ts`, both `ContextTab.test.tsx`, `ProjectContextBlock.test.tsx`, `TraceBody.test.tsx`, `reviewer-core/test/prompt-project-context.test.ts`. They must stay green (`cmd: locked`).
- Reuse: `validateAttachPath`, `docType`, `buildExcerpt` (`server/src/modules/project-context/helpers.ts`), `MAX_DOC_BYTES` (`constants.ts:4`), `AppError` (`server/src/platform/errors.ts:7`), `TokenEstimator` (`ports.ts:3`), `api.put` and `ApiError` (`client/src/lib/api.ts`), `queryKeys` (`client/src/lib/hooks/keys.ts`), `Button`/`Markdown`/`Textarea` from `@devdigest/ui`, `notify` from `@/lib/toast`.
- Errors: semantic 400/404/409/500 — `new AppError(code, fixedMessage, status)` (`server/INSIGHTS.md` › "Use a bare AppError for 400; ValidationError is 422"); the global handler returns `err.message` for non-`AppError` errors (`server/src/app.ts:173-176`), so the service MUST catch all fs write errors and throw `AppError('context_doc_write_failed', 'Could not save the document', 500)`.
- Logs and error messages: never contain the document text or the clone's absolute path (AC-33, AC-34, NFR-6).

## Interfaces
- `SpecFile.content_hash` — existing `server/src/vendor/shared/contracts/platform.ts:252-262` + client copy — NEW field `z.string().regex(/^[0-9a-f]{64}$/).nullish()` — T1; consumed by T3 (GET/PUT), T4/T6 (client).
- `SaveContextDocumentInput` / type — NEW in `contracts/project-context.ts` (both copies): `{ path: z.string().min(1).max(1024), content: z.string(), expected_hash: z.string().regex(/^[0-9a-f]{64}$/) }`; response — `SpecFile` — T1; consumed by T3 (route body), T4.
- `DocVersionedResult = { ok: true; text: string; hash: string } | { ok: false; reason: ProjectContextSkipReason }` — NEW in `server/src/modules/project-context/ports.ts` — T1.
- `DocWriteResult = { ok: true } | { ok: false; reason: 'invalid_path' | 'not_found' | 'write_failed' }` — NEW in `ports.ts` — T1.
- `DocumentSource.readTextVersioned(cloneRoot: string, rel: string, opts: { maxBytes: number }): Promise<DocVersionedResult>` — NEW port method — T1 (signature), T2 (implementation in `FsDocumentSource`), T3 (consumer). `readText` unchanged (D1).
- `DocumentSource.writeText(cloneRoot: string, rel: string, bytes: Uint8Array): Promise<DocWriteResult>` — NEW port method — T1, T2, T3.
- `SaveLog = { info(obj: Record<string, unknown>, msg: string): void }` — NEW type in `ports.ts` — T1; T3.
- `readContainedTextHashed(cloneRoot: string, rel: string, opts: { maxBytes: number }): Promise<ContainedHashedResult>` — NEW in `server/src/platform/contained-read.ts`; `ContainedHashedResult = { ok: true; text: string; hash: string } | { ok: false; reason: 'not_found' | 'too_large' | 'unreadable' }` — stub T1, impl T2.
- `writeContainedText(cloneRoot: string, rel: string, bytes: Uint8Array, hooks?: { beforeRename?: () => Promise<void> }): Promise<ContainedWriteResult>`; `ContainedWriteResult = { ok: true } | { ok: false; reason: 'invalid_path' | 'not_found' | 'write_failed' }` — NEW in `contained-read.ts`; `hooks.beforeRename` — a test seam for AC-23 ("target swapped for a symlink before rename"); fs functions are imported by name from `node:fs/promises` so the test can `vi.mock` `rename` — stub T1, impl T2.
- `ProjectContextService.saveDocument(ws: string, repoId: string, input: SaveContextDocumentInput, log: SaveLog): Promise<SpecFile>` — NEW — stub T1, impl T3.
- `KeyedLock` — NEW `server/src/modules/project-context/keyed-lock.ts`: `class KeyedLock { run<T>(key: string, fn: () => Promise<T>): Promise<T> }` — T3 (no stub needed: the locked tests do not import it).
- `PUT /repos/:id/context/file` — NEW in `server/src/modules/project-context/routes.ts`: `schema: { params: IdParams, body: SaveContextDocumentInput, response: { 200: SpecFile } }`, handler: `getContext` → `service().saveDocument(workspaceId, req.params.id, req.body, req.log)` — T1 (full thin handler; the service is a stub).
- `queryKeys.skillContextAll: () => ["skill-context"] as const` — NEW in `client/src/lib/hooks/keys.ts` — T1; consumed by T4.
- `useSaveContextDocument(repoId: string)` → `UseMutationResult<SpecFile, Error, SaveContextDocumentVars>`; `SaveContextDocumentVars = { path: string; content: string; expectedHash: string }` — NEW in `client/src/lib/hooks/context.ts` — stub T1, impl T4, consumed by T6.
- `Textarea` NEW optional props `ariaLabel?: string`, `autoFocus?: boolean`, `onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void` — `client/src/vendor/ui/kit/Textarea.tsx` — T5; consumed T7.
- `useDocumentEditor` — NEW `ProjectContextView/useDocumentEditor.ts` — T6; consumed by T7 (see T6).

## Locked acceptance tests
Written by `test-writer` after Wave 0, before implementation; then locked (sha256). Each `it` name starts with `AC-n`. The path `PCV` = `client/src/app/repos/[repoId]/context/_components/ProjectContextView`.

| Test file (NEW) | Covers (AC ids) | Lane (unit / it / client) | Needs stubs from |
|---|---|---|---|
| `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` | AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-18, AC-19, AC-20 | client | T1 (`content_hash` contract in fixtures) |
| `client/src/lib/hooks/context.save.test.tsx` | AC-9, AC-11, AC-14 | client | T1 (`useSaveContextDocument`, `queryKeys.skillContextAll`) |
| `server/test/contained-write.test.ts` | AC-23, AC-27 | unit | T1 (`writeContainedText`) |
| `server/test/project-context-save.service.test.ts` | AC-30, AC-33, AC-34 | unit | T1 (`saveDocument`, `DocumentSource` types) |
| `server/test/project-context-save.it.test.ts` | AC-21, AC-22, AC-24, AC-25, AC-26, AC-28, AC-29, AC-31, AC-32, AC-35, AC-36, AC-40 | it | T1 (route + stub service) |
| `server/test/project-context-save-run.it.test.ts` | AC-37, AC-38 | it | T1 |
| `server/test/project-context-save-contract.test.ts` | AC-21, AC-22 | unit | T1 (contracts) |
| `server/test/git-sync-reset.test.ts` | AC-39 | unit | — (behavior already exists: `server/src/adapters/git/simple-git.ts:213-225`) |

Guidance for test-writer (to avoid repeating the F002 relocks, root `INSIGHTS.md` › "Locked acceptance tests must be checked against the intended implementation and the real environment"):
- Edit test: copy the `startServer`/`renderView` approach from the locked `ProjectContextView.test.tsx` (read only), but wrap in `ToastProvider` (from `@/lib/toast`) and create the `QueryClient` with the same `MutationCache.onError` as `client/src/lib/providers.tsx:43-48` (or render inside `Providers`), so that AC-14 "exactly one toast" proves the role of `meta.inlineError`. The document fixture carries a `content_hash` (64 hex). Error responses are functions (`client/INSIGHTS.md` › "A plain-object route in mockFetch cannot fail"). Find the banner/toast by text, not `findByRole("status")` (`client/INSIGHTS.md` › "findByRole("status") returns the empty toast region"). Phrase the XSS checks AC-5/AC-18 as "no `script`/`a` element was created" (`client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it"). AC-16/AC-15 — `vi.spyOn(window, "confirm")`; AC-15 — mock `navigator.clipboard.writeText`; AC-17 — spy on `window.addEventListener`/`removeEventListener` with `"beforeunload"`.
- AC-23 rename-failure: `vi.mock("node:fs/promises", …)` with a partial mock of `rename`; symlink swap — via `hooks.beforeRename`. Check mode `0640` with `stat().mode & 0o777`.
- it tests: the `appWith()`/`makeClone` approach from the locked `server/test/project-context.it.test.ts:43-70` (read only); AC-36 — the `MockLLMProvider`/`MockEmbedder` counters from `server/src/adapters/mocks.ts`; AC-37/AC-38 — the run-test pattern from the locked `server/test/project-context-run.it.test.ts`.
- `pnpm lint` on the new client tests before the lock (no `as any`).

## Waves (single-agent: execute in this order)
| Wave | Tasks | Depends on |
|---|---|---|
| 0 | T1 | — |
| — | RED: test-writer → `red_check.py` → `lock_tests.py lock` | T1 |
| 1 | T2, T4, T5 | T1 |
| 2 | T3, T6 | T2 (T3), T4 (T6) |
| 3 | T7 | T5, T6 |

## Tasks

### T1 — Wave 0: contracts, port, stubs, route, cache key
- **Track:** backend · **Wave:** 0 · **Depends on:** —
- **Goal:** Additive contracts in both copies, new port types, stubs for every symbol the locked tests import, a thin PUT route and the `skill-context` prefix key.
- **Covers:** AC-21, AC-22 (contract part); NFR-7
- **Files owned:** modify: `server/src/vendor/shared/contracts/platform.ts`, `client/src/vendor/shared/contracts/platform.ts`, `server/src/vendor/shared/contracts/project-context.ts`, `client/src/vendor/shared/contracts/project-context.ts`, `server/src/modules/project-context/ports.ts`, `server/src/platform/contained-read.ts`, `server/src/adapters/docs/fs-document-source.ts`, `server/src/modules/project-context/service.ts`, `server/src/modules/project-context/routes.ts`, `client/src/lib/hooks/keys.ts`, `client/src/lib/hooks/context.ts`
- **Read-only context:** `server/src/vendor/shared/index.ts:23-24`, `server/src/modules/project-context/routes.ts:36-43`, `client/src/lib/hooks/context.ts:1-35`, `scripts/check-contracts.sh`
- **Steps:**
  1. `SpecFile`: add `content_hash` (64 lowercase hex, `.nullish()`) next to `content`, with the comment "single-document routes only" — identical in both `platform.ts` copies.
  2. `project-context.ts` (both copies): `SaveContextDocumentInput` + `export type` per Interfaces; `path` — the same rule as `ContextFileQuery.path`. Do not change `index.ts` (`export *`).
  3. `ports.ts`: add `DocVersionedResult`, `DocWriteResult`, `SaveLog`, and the methods `readTextVersioned`, `writeText` to `DocumentSource`; do not change `readText`/`DocReadResult`.
  4. `contained-read.ts`: export `ContainedHashedResult`, `ContainedWriteResult`, and the stubs `readContainedTextHashed`, `writeContainedText` with the body `throw new Error('NOT_IMPLEMENTED')`. Do not change `readContainedText`.
  5. `FsDocumentSource`: methods `readTextVersioned` → `readContainedTextHashed`, `writeText` → `writeContainedText` (delegation).
  6. `ProjectContextService.saveDocument` stub (`throw new Error('NOT_IMPLEMENTED')`).
  7. `routes.ts`: PUT `/repos/:id/context/file` per Interfaces; update the doc comment listing the routes.
  8. `keys.ts`: `skillContextAll` with a prefix comment (like `agentContextAll`). `context.ts`: stub `useSaveContextDocument` + `SaveContextDocumentVars` (body `throw new Error('NOT_IMPLEMENTED')`).
- **Insights to read:** `server/INSIGHTS.md` › "Read the zod skill as Zod 3, not v4" — `z.string().regex(...)`, no v4 API; root `INSIGHTS.md` › "Do not change a contract's semantics only to silence a non-critical tooling warning" — `nullish` for `content_hash`, do not change the semantics of existing fields.
- **Skills:** `zod`, `onion-architecture`
- **Risk:** high — a contract in two copies and the security-critical file `contained-read.ts`.
- **Acceptance:**
  - [T1.A1] cmd: contracts
  - [T1.A2] cmd: typecheck server
  - [T1.A3] cmd: typecheck client
  - [T1.A4] cmd: typecheck mcp
  - [T1.A5] grep: `content_hash` in `*/src/vendor/shared/contracts/platform.ts` expect =2
  - [T1.A6] grep: `export const SaveContextDocumentInput` in `*/src/vendor/shared/contracts/project-context.ts` expect =2
  - [T1.A7] grep: `'/repos/:id/context/file'` in `server/src/modules/project-context/routes.ts` expect =2
  - [T1.A8] grep: `skillContextAll` in `client/src/lib/hooks/keys.ts` expect =1
  - [T1.A9] test: `server/test/project-context-save-contract.test.ts` :: "AC-21"
  - [T1.A10] test: `server/test/project-context-save-contract.test.ts` :: "AC-22"
  - [T1.A11] cmd: locked
- **Verify (local, targeted):** `pnpm typecheck` in server and client; `npm run typecheck` in mcp; `scripts/check-contracts.sh`.

### T2 — Contained hashed read and contained atomic write
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** Implement `readContainedTextHashed` and `writeContainedText` (strict realpath, exclusive temp, mode, lstat re-check, rename, cleanup).
- **Covers:** AC-21, AC-23, AC-27, AC-33
- **Files owned:** modify: `server/src/platform/contained-read.ts` · unit tests (free): `server/test/contained-read-hashed.test.ts` (NEW)
- **Read-only context:** `server/src/platform/contained-read.ts:14-79`, `server/src/adapters/docs/fs-document-source.ts:44-47`
- **Steps:**
  1. Unit test first (free file): hash = SHA-256 of the same bytes that were decoded; `too_large`/`unreadable`/`not_found` carry no `hash`.
  2. `readContainedTextHashed`: the same sequence as `readContainedText` (containment → `stat` → size → `readFile` as a Buffer → fatal UTF-8 decode), plus `createHash('sha256').update(bytes).digest('hex')` over THE SAME buffer. Extract the shared part into a private function, but the external result of `readContainedText` stays exactly `{ ok: true, text }` (locked `contained-read-text.test.ts`).
  3. `writeContainedText`: (a) `realRoot = realpath(cloneRoot)`; `expected = resolve(realRoot, rel)`; `realpath(expected)` (ENOENT → `not_found`); `!==` expected → `invalid_path`; reject an empty/absolute/NUL `rel` or one with a `..` segment; check containment explicitly: `expected === realRoot + sep + …`, i.e. `expected.startsWith(realRoot + sep)` (or reuse `resolveContainedPath`, `contained-read.ts:14-27`), otherwise `invalid_path`. (b) `lstat(expected)` — not a regular file → `invalid_path`; `mode = st.mode & 0o7777`. (c) temp in `dirname(expected)`: name `.devdigest-save-<randomBytes(8) hex>.tmp` (never `.md`), `open(tmp, 'wx', mode)`, then `realpath(dirname(tmp))` must equal `dirname(expected)` (protects against an ancestor directory being swapped for a symlink between the check and the temp creation), otherwise `unlink(tmp)` and `invalid_path`; `fh.chmod(mode)` (bypass umask), write `bytes`, `close`; no `fsync`. (d) `await hooks?.beforeRename?.()`. (e) `lstat(expected)` again: not a regular file → cleanup + `invalid_path`. (f) `rename(tmp, expected)`. (g) any error after the temp is created → best-effort `unlink(tmp)` and `write_failed` (or `invalid_path` for step e); open/write errors → `write_failed`. The function NEVER throws and never returns `err.message`.
  4. Import `open`, `rename`, `unlink`, `lstat`, `realpath` by name from `node:fs/promises` (test `vi.mock`).
- **Insights to read:** —
- **Skills:** `security`, `onion-architecture`
- **Risk:** high — a security-critical path (`scripts/agent/security-critical.json:6`), writing to disk outside the DB, symlink/TOCTOU.
- **Acceptance:**
  - [T2.A1] cmd: typecheck server
  - [T2.A2] test: `server/test/contained-write.test.ts` :: "AC-23"
  - [T2.A3] test: `server/test/contained-write.test.ts` :: "AC-27"
  - [T2.A4] grep: `NOT_IMPLEMENTED` in `server/src/platform/contained-read.ts` expect 0
  - [T2.A5] semantic: the temp file is created with `'wx'` in the target's directory, its name does not end in `.md`, the target's mode is preserved, no temp file remains after success or any error, and the realpath equality is checked before writing (risk: high)
  - [T2.A6] cmd: locked
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/contained-write.test.ts test/contained-read-hashed.test.ts test/contained-read-text.test.ts`.

### T3 — Save use case, `content_hash` in GET, lock, log
- **Track:** backend · **Wave:** 2 · **Depends on:** T2
- **Goal:** `saveDocument` in the §Dependencies order, `content_hash` in `getDocument`, `KeyedLock`, one log line, a fixed 500 message.
- **Covers:** AC-21, AC-22, AC-24, AC-25, AC-26, AC-28, AC-29, AC-30, AC-31, AC-32, AC-33, AC-34, AC-35, AC-36, AC-37, AC-38, AC-39, AC-40; NFR-2, NFR-6
- **Files owned:** create: `server/src/modules/project-context/keyed-lock.ts` · modify: `server/src/modules/project-context/service.ts`, `server/src/modules/project-context/helpers.ts`, `server/src/modules/project-context/constants.ts` · unit tests (free): `server/test/keyed-lock.test.ts` (NEW), `server/test/project-context-save-helpers.test.ts` (NEW)
- **Read-only context:** `server/src/modules/project-context/service.ts:30-76,208-214,252-256`, `server/src/platform/errors.ts:7-23`, `server/src/app.ts:130-178`, `server/src/modules/reviews/routes.ts:41` (the `req.log` pattern)
- **Steps:**
  1. Unit tests first: `KeyedLock` (serialization of one key, parallelism of different keys, release after reject); helper `hasLoneSurrogate`.
  2. `keyed-lock.ts`: an in-process `Map<string, Promise<unknown>>` chain, key removal after completion, release in `finally`.
  3. `helpers.ts`: `hasLoneSurrogate(text: string): boolean` (a regex for unpaired `\uD800-\uDBFF` / `\uDC00-\uDFFF`; `String.prototype.isWellFormed` is not typed under `lib: ES2022`, `server/tsconfig.json:20`). The hash is NOT computed in the service: the adapter always provides it (`readTextVersioned`), including for freshly written bytes (step 6.7), so the service does not import `node:crypto`/`node:fs`.
  4. `constants.ts`: `SAVE_WRITE_FAILED_MESSAGE = 'Could not save the document'` (data only).
  5. `getDocument`: replace `readText` with `readTextVersioned` and add `content_hash: read.hash` to the response; in the `content: null` branches — `content_hash: null`. `listDocuments`, `readAll`, `buildList`, `resolveForRun` stay unchanged (they use `readText`).
  6. `saveDocument(ws, repoId, input, log)`: (1) `validateAttachPath(input.path)` otherwise 400 `invalid_context_path` (AC-26); (2) `requireRepo` → 404 (AC-31); (3) `!clonePath` or `discover` = null → the existing `notCloned()` (AC-32); (4) path not in `discover` → 404 `context_doc_not_found` (AC-40); (5) `bytes = Buffer.from(input.content, 'utf8')`; `> MAX_DOC_BYTES` → 400 `context_doc_too_large` (AC-28); a current size from discovery `> MAX_DOC_BYTES` or `readTextVersioned` = `too_large`/`unreadable` → 400 `context_doc_not_editable` (AC-29); `hasLoneSurrogate` → 400 `invalid_context_content` (AC-30); (6) `lock.run(`${repoId}:${path}`)`: `readTextVersioned` again — `not_found` → 404 `context_doc_not_found`, other `!ok` or `hash !== expected_hash` → 409 `context_doc_conflict` (AC-24, R4); `writeText` — `invalid_path` → 400 `invalid_context_path` (AC-27), `not_found` → 404 `context_doc_not_found`, `write_failed` or any throw → 500 `context_doc_write_failed` with `SAVE_WRITE_FAILED_MESSAGE` (AC-33); (7) recompute INSIDE `lock.run`: `readTextVersioned` of the written file (gives the `hash` of the same bytes) or, if the read fails, 500 `context_doc_write_failed`; return a `SpecFile` `{ path, type: docType, size: bytes.length, tokens: tokens.count(text), too_large: false, excerpt: buildExcerpt(text), content: text, content_hash: hash }` (AC-22); (8) the whole `saveDocument` is wrapped so that any non-`AppError` (including from `tokens.count`, `buildExcerpt`) is turned into `new AppError('context_doc_write_failed', SAVE_WRITE_FAILED_MESSAGE, 500)` and never reaches the global handler (`app.ts:173-176`); `try/finally`: exactly one `log.info({ repoId, path, bytes: bytes.length, outcome }, 'project-context save')`, `outcome` = `'saved'` or `AppError.code` (for a non-AppError — `context_doc_write_failed`); no text, no `clonePath`, no `log.child` (AC-34).
  7. No repository write calls, LLM, embedder or jobs (AC-35, AC-36). AC-37/AC-38/AC-39 — no new code: the run reads the file via `resolveForRun`, the snapshot is already in the DB, `sync()` already does `reset --hard`; proven by the locked tests.
- **Insights to read:** `server/INSIGHTS.md` › "Use a bare AppError for 400; ValidationError is 422" — 400/409/500 via `new AppError(code, msg, status)`.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — authz (workspace scope), writing to the working tree, concurrency, path leakage in errors/logs.
- **Acceptance:**
  - [T3.A1] cmd: typecheck server
  - [T3.A2] test: `server/test/project-context-save.it.test.ts` :: "AC-21"
  - [T3.A3] test: `server/test/project-context-save.it.test.ts` :: "AC-22"
  - [T3.A4] test: `server/test/project-context-save.it.test.ts` :: "AC-24"
  - [T3.A5] test: `server/test/project-context-save.it.test.ts` :: "AC-25"
  - [T3.A6] test: `server/test/project-context-save.it.test.ts` :: "AC-26"
  - [T3.A7] test: `server/test/project-context-save.it.test.ts` :: "AC-28"
  - [T3.A8] test: `server/test/project-context-save.it.test.ts` :: "AC-29"
  - [T3.A9] test: `server/test/project-context-save.service.test.ts` :: "AC-30"
  - [T3.A10] test: `server/test/project-context-save.it.test.ts` :: "AC-31"
  - [T3.A11] test: `server/test/project-context-save.it.test.ts` :: "AC-32"
  - [T3.A12] test: `server/test/project-context-save.service.test.ts` :: "AC-33"
  - [T3.A13] test: `server/test/project-context-save.service.test.ts` :: "AC-34"
  - [T3.A14] test: `server/test/project-context-save.it.test.ts` :: "AC-35"
  - [T3.A15] test: `server/test/project-context-save.it.test.ts` :: "AC-36"
  - [T3.A16] test: `server/test/project-context-save-run.it.test.ts` :: "AC-37"
  - [T3.A17] test: `server/test/project-context-save-run.it.test.ts` :: "AC-38"
  - [T3.A18] test: `server/test/git-sync-reset.test.ts` :: "AC-39"
  - [T3.A19] test: `server/test/project-context-save.it.test.ts` :: "AC-40"
  - [T3.A20] grep: `NOT_IMPLEMENTED` in `server/src/modules/project-context/service.ts` expect 0
  - [T3.A21] grep: `drizzle-orm|node:` in `server/src/modules/project-context/service.ts` expect 0
  - [T3.A22] semantic: even a throw with an absolute path in `err.message` (from any service step) yields only the fixed 500 message; no error response and no save log line contains the clone's absolute path or the document text; a 500 always carries the fixed message (risk: high)
  - [T3.A23] cmd: integration server
  - [T3.A24] cmd: locked
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/keyed-lock.test.ts test/project-context-save-helpers.test.ts test/project-context-save.service.test.ts`; `pnpm exec vitest run test/project-context-save.it.test.ts test/project-context-save-run.it.test.ts` (Docker).

### T4 — Client save hook with cache refresh
- **Track:** ui · **Wave:** 1 · **Depends on:** T1
- **Goal:** `useSaveContextDocument` with `meta: { inlineError: true }` and the AC-11 cache updates.
- **Covers:** AC-9, AC-11, AC-14
- **Files owned:** modify: `client/src/lib/hooks/context.ts`
- **Read-only context:** `client/src/lib/hooks/context.ts:78-107`, `client/src/lib/hooks/keys.ts:20-39`, `client/src/lib/hooks/skills.ts:45-62` (the `meta` pattern)
- **Steps:**
  1. `mutationFn`: `api.put<SpecFile>(`${repoPath(repoId)}/context/file`, { path, content, expected_hash: expectedHash })`.
  2. `meta: { inlineError: true }`; no `retry` at the hook level (`client/INSIGHTS.md` › "Per-query retry overrides on hooks").
  3. `onSuccess(doc, vars)`: `qc.setQueryData(queryKeys.contextDoc(repoId, vars.path), doc)`; `invalidateQueries` for `queryKeys.context(repoId)`, `queryKeys.contextUsage(repoId, vars.path)`, `queryKeys.agentContextAll()`, `queryKeys.skillContextAll()`.
  4. No toasts in the hook (toasts live in T6).
- **Insights to read:** `client/INSIGHTS.md` › "Don't toast mutation errors in components" (the update about `meta: { inlineError: true }`).
- **Skills:** `frontend-architecture`
- **Risk:** normal — cache invariants; no security-critical path.
- **Acceptance:**
  - [T4.A1] cmd: typecheck client
  - [T4.A2] test: `client/src/lib/hooks/context.save.test.tsx` :: "AC-11"
  - [T4.A3] test: `client/src/lib/hooks/context.save.test.tsx` :: "AC-9"
  - [T4.A4] test: `client/src/lib/hooks/context.save.test.tsx` :: "AC-14"
  - [T4.A5] grep: `inlineError: true` in `client/src/lib/hooks/context.ts` expect =1
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/lib/hooks/context.save.test.tsx src/lib/hooks/context.test.ts`.

### T5 — `Textarea` from `@devdigest/ui`: accessible name, autofocus, keydown
- **Track:** ui · **Wave:** 1 · **Depends on:** T1
- **Goal:** Additive optional props for the editor and their display in `/showcase`.
- **Covers:** AC-3, AC-5, AC-19, AC-20
- **Files owned:** modify: `client/src/vendor/ui/kit/Textarea.tsx`, `client/src/components/showcase/Showcase.tsx`
- **Read-only context:** `client/src/vendor/ui/kit/Textarea.tsx:1-38`, `client/src/components/showcase/Showcase.tsx:165-175`, `client/src/vendor/ui/README.md`
- **Steps:**
  1. Add `ariaLabel` → `aria-label`, `autoFocus`, `onKeyDown`; existing call sites unchanged; CSS variables only.
  2. Add an example with `ariaLabel` to Showcase (`client/AGENTS.md` gotcha).
- **Insights to read:** —
- **Skills:** `frontend-architecture`
- **Risk:** low — additive props on a shared component.
- **Acceptance:**
  - [T5.A1] cmd: typecheck client
  - [T5.A2] grep: `ariaLabel` in `client/src/vendor/ui/kit/Textarea.tsx` expect >=1
  - [T5.A3] grep: `ariaLabel` in `client/src/components/showcase/Showcase.tsx` expect >=1
  - [T5.A5] cmd: unit client
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/components/showcase`.

### T6 — Helpers and the editor state hook
- **Track:** ui · **Wave:** 2 · **Depends on:** T4
- **Goal:** All Edit logic (draft, dirty, guards, save/cancel/conflict, beforeunload, Ctrl/Cmd+S) in a hook and pure functions.
- **Covers:** AC-7, AC-8, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-20
- **Files owned:** create: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/constants.ts` · modify: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/helpers.ts` · unit tests (free): `client/src/app/repos/[repoId]/context/_components/ProjectContextView/helpers.test.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.test.tsx` (NEW)
- **Read-only context:** `client/src/lib/toast.tsx:24-39`, `client/src/lib/api.ts:8-17`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx:17-33`
- **Steps:**
  1. Unit tests first (helpers.test.ts — not locked, extend it).
  2. `constants.ts`: `MAX_DOC_BYTES = 65536`, `SAVE_ERROR_CODES` (the 6 AC-14 codes, `as const`), `CONFLICT_CODE = "context_doc_conflict"`.
  3. `helpers.ts`: `normalizeEol(text)` (`\r\n`, `\r` → `\n`), `utf8ByteLength(text)` (`new TextEncoder().encode(text).length`), `toKiB(bytes)`, `saveErrorKey(err: unknown)` → `editor.saveError.<code>` or `editor.saveError.generic`, `isSaveShortcut(e)` (`key` `s`/`S` with `ctrlKey || metaKey`, no `altKey`).
  4. `useDocumentEditor({ repoId, doc, refetch })` (doc = `SpecFile | undefined`, `isDocReady`): state `{ mode: "preview" | "edit", draft: string | null, conflict: boolean }` (a single `useReducer`/`useState` object). Derived: `loadedText = normalizeEol(doc.content)`, `isDirty`, `bytes`, `isTooLarge`, `canEdit` (content and content_hash not null and the doc is ready), `canSave` (dirty && !tooLarge && !mutation.isPending). Actions: `enterEdit`, `enterPreview` (keeps the draft, AC-18), `change`, `save` (guard `canSave`; `mutate({ path, content: draft, expectedHash })`; onSuccess → reset, mode preview, `notify.success(t("editor.saved"))`; onError → 409 `context_doc_conflict` → `conflict = true`, no toast; otherwise `notify.error(t(saveErrorKey(err)))` — exactly one), `cancel`, `reloadLatest` (`window.confirm(t("editor.discardConfirm"))` → reset + `refetch` of the document; `refetch` is a hook parameter from `useContextDoc` in the View, no direct fetch), `copyDraft` (`navigator.clipboard?.writeText(draft)`), `confirmDiscard()` (true if not dirty or the user confirmed), `reset()`, `handleEditorKeyDown(e)` (`isSaveShortcut` → `preventDefault` + `save`).
  5. One `useEffect`: a `beforeunload` listener only while `isDirty` (cleanup removes it).
  6. `notify` instead of `useToast` (D2, R6).
- **Insights to read:** `client/INSIGHTS.md` › "Awaiting mutateAsync in a click handler without catch" — use `mutate` with callbacks or `try/catch`; `client/INSIGHTS.md` › "Don't toast mutation errors in components" — here the error toast is deliberately local, because `meta.inlineError` disables the global one.
- **Skills:** `frontend-architecture`, `next-best-practices`
- **Risk:** normal — draft loss / duplicate toasts; not security-critical.
- **Acceptance:**
  - [T6.A1] cmd: typecheck client
  - [T6.A4] grep: `useToast` in `client/src/app/repos/[repoId]/context/_components/ProjectContextView/**/*.ts*` expect 0
  - [T6.A5] grep: `beforeunload` in `client/src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.ts` expect >=1
  - [T6.A6] grep: `addEventListener\("keydown"` in `client/src/app/repos/[repoId]/context/_components/ProjectContextView/**/*.ts*` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/context/_components/ProjectContextView/helpers.test.ts" "src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.test.tsx"`.

### T7 — UI: toggle, editor, notice, conflict banner, guards, i18n
- **Track:** ui · **Wave:** 3 · **Depends on:** T5, T6
- **Goal:** Wire `useDocumentEditor` into `ProjectContextView` and render all Edit states per AC-1…AC-20.
- **Covers:** AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-18, AC-19, AC-20; NFR-4, NFR-5, NFR-8
- **Files owned:** create: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/ModeToggle/ModeToggle.tsx`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/ModeToggle/index.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/DocumentEditor.tsx`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/index.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/styles.ts` · modify: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/styles.ts`, `client/messages/en/context.json` · unit tests (free): `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/ModeToggle/ModeToggle.test.tsx` (NEW), `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/DocumentEditor.test.tsx` (NEW)
- **Read-only context:** `client/src/app/repos/[repoId]/pulls/[number]/_components/DiffTab/_components/OrderToggle/OrderToggle.tsx` (the `role="group"` + `aria-pressed` pattern), `client/src/vendor/ui/primitives/Button.tsx:10-82` (`...rest` → `aria-*`), `client/src/lib/repo-context.tsx` (`activeRepo.full_name`)
- **Steps:**
  1. `context.json`: `mode.preview` → "Preview", `mode.edit` → "Edit"; NEW `mode.label`, `editor.label` ("Edit {path}"), `editor.notEditable`, `editor.localOnlyNotice` (the AC-6 text with `{repo}`), `editor.unsaved`, `editor.cancel`, `editor.saved`, `editor.tooLarge` (with `{kib}`), `editor.conflict`, `editor.reloadLatest` ("Reload latest"), `editor.copyMyText` ("Copy my text"), `editor.discardConfirm`, `editor.saveError.{invalid_context_path,context_doc_not_found,context_doc_too_large,context_doc_not_editable,invalid_context_content,context_doc_write_failed,generic}`. Do not change the existing `editor.save|saving|loadError`.
  2. `ModeToggle`: `role="group"` with `aria-label` `mode.label`, two `Button`s from `@devdigest/ui` with `aria-pressed`; Edit is `disabled` when `!canEdit`, with `aria-describedby` pointing to the visible `editor.notEditable` text only when `content`/`content_hash` = null (AC-4).
  3. `DocumentEditor`: the AC-6 notice (full name from `useActiveRepo`), `Textarea` (`ariaLabel` = `editor.label` with the path, `autoFocus`, `onKeyDown` = `handleEditorKeyDown`, `mono`), the size `editor.tooLarge` when exceeded, `Save` (label `editor.saving` during the request, `disabled={!canSave}`), `Cancel`, the `editor.conflict` banner with two buttons. Plain text only — no `Markdown` in Edit (AC-5, NFR-8).
  4. `ProjectContextView`: document heading = path + `ModeToggle` + an `editor.unsaved` marker when dirty; Preview renders `<Markdown skipHtml>{draft ?? loadedText}</Markdown>` (AC-18); selection in the tree: `if (!editor.confirmDiscard()) return; editor.reset(); setSelected(path)` (AC-2, AC-16); `handleRefresh` first runs `confirmDiscard` + `reset` (AC-16), then the existing logic (the locked F002/AC-6 stays green). On `doc.isError`/loading — Edit is disabled (AC-4).
  5. Focus after Save/Cancel goes to the visible Edit button (NFR-4).
- **Insights to read:** `client/INSIGHTS.md` › "A view toggle must show the order actually rendered, not the stored preference" — `aria-pressed` reflects the mode actually shown (Edit unavailable → Preview pressed); `client/INSIGHTS.md` › "Status colour tokens are --ok / --warn / --crit" — the conflict banner uses `--warn`/`--warn-bg`; `client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it" — see R9.
- **Skills:** `frontend-architecture`, `next-best-practices`
- **Risk:** normal — UI behavior; the locked F002 page test must stay green.
- **Acceptance:**
  - [T7.A1] cmd: typecheck client
  - [T7.A2] cmd: lint client
  - [T7.A24] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-3"
  - [T7.A25] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-13"
  - [T7.A26] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-17"
  - [T7.A3] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-1"
  - [T7.A4] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-2"
  - [T7.A5] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-4"
  - [T7.A6] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-5"
  - [T7.A7] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-6"
  - [T7.A8] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-7"
  - [T7.A9] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-8"
  - [T7.A10] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-9"
  - [T7.A11] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-10"
  - [T7.A12] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-12"
  - [T7.A13] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-14"
  - [T7.A14] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-15"
  - [T7.A15] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-16"
  - [T7.A16] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-18"
  - [T7.A17] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-19"
  - [T7.A18] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-20"
  - [T7.A19] grep: `"preview": "Preview"` in `client/messages/en/context.json` expect =1
  - [T7.A20] grep: `localOnlyNotice` in `client/messages/en/context.json` expect =1
  - [T7.A21] grep: `<textarea` in `client/src/app/**/*.tsx` expect 0
  - [T7.A22] cmd: locked
  - [T7.A23] cmd: unit client
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm lint`; `pnpm exec vitest run "src/app/repos/[repoId]/context"`.

## Risks
- Locked F002 tests break if the shape of `readText`/`readContainedText` changes — D1 (a new method), `cmd: locked` in T1/T2/T3/T7.
- `useToast` without a provider breaks the locked page test — D2 (`notify`), grep T6.A4.
- TOCTOU / symlink swap between the check and rename — realpath equality + a repeated `lstat` + a temp in the same directory; the residual risk after mitigation (the `realpath(dirname(tmp))` check in T2; swapping an ancestor directory between that check and `rename` — `rename` does not follow a symlink target, so writing to a foreign file is impossible) is acceptable for local-first (spec AC-23); flag it for architecture-reviewer.
- umask trims the temp file's mode — an explicit `fh.chmod(mode)`.
- Absolute path leakage via the global handler (`server/src/app.ts:173-176`) — the service catches all write errors and throws a fixed `AppError` (T3.A22).
- The lock is per-process only — NFR-9, documented.
- Duplicate error toast — `meta.inlineError` + one local `notify.error`; proven by the edit test with a real `MutationCache`.

## Follow-ups
- e2e flow (agent-browser): open a document → Edit → Save → Preview shows the text (via the main session / `e2e/`).
- Docs via `doc-writer`: `server/README.md` §API map (the new PUT), `client/README.md` (Edit mode), a note about local-only edit.
- Main session (decision needed, F9): consider adding `server/src/adapters/docs/**` to `scripts/agent/security-critical.json` (the adapter now writes to disk).
- Main session: update `client/INSIGHTS.md` (R9: `stripRawHtml` no longer exists, the page uses `<Markdown skipHtml>`).

## Proposed extras (not planned)
- A shared `skipHtml`-by-default for `Markdown`, so pages do not depend on a prop on each page.
- A "modified locally" badge (already deferred in the spec).

## Open questions / assumptions
- D1 (relock or a new port method) — default assumed: the new `readTextVersioned` method, no relock; needs user confirmation.
- R3 `..` — default assumed: the segment rule of `validateAttachPath`.
- R4 outcome of a failed re-read under the lock — default assumed: 404 for `not_found`, otherwise 409 `context_doc_conflict`.
- R5 order AC-28 → AC-29 → AC-30.
- R7 other codes/statuses on the client — `editor.saveError.generic`.
- D7 "Reload latest" uses `context.editor.discardConfirm`.
