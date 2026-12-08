# Spec: Project Context — edit an existing document (Preview | Edit)
Spec ID: F002-01
Parent: F002
Created: 2026-12-08
Status: approved
Supersedes: F002 (partial: only the "view-only page / no editing from the UI" non-goal, for editing existing discovered documents; every other F002 requirement stays in force)

## Problem and user

**User:** a reviewer-owner who keeps project rules (specs, architecture docs, insights) as `.md` files in a repo and
attaches them to agents and skills (F002).

**Today:**
- The Project Context page is view-only: selecting a document shows its path, "Used by N agents · M skills" and a
  sanitised markdown preview, with no way to change the text
  (`client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx:88-107`). The parent
  spec dropped the design's Edit toggle on purpose (`specs/F002-project-context/spec/SPEC.md:56`, `:86`).
- i18n keys for the toggle and the editor already exist but are unused: `context.mode.preview|edit`,
  `context.editor.save|saving` (`client/messages/en/context.json:15-23`; no reference under `client/src`).
- The API has read routes only: list, single file (with `content`), usage, and agent/skill attachments
  (`server/src/modules/project-context/routes.ts:15-22`). The single-file read answers 404 for an undiscovered path and
  returns `content: null` when the file is larger than 64 KiB or unreadable
  (`server/src/modules/project-context/service.ts:56-76`).
- File access goes through the `DocumentSource` port, whose read result carries no version information
  (`server/src/modules/project-context/ports.ts:7-15`), implemented by `FsDocumentSource` over the read-only containment
  helpers (`server/src/adapters/docs/fs-document-source.ts:33-47`, `server/src/platform/contained-read.ts:14-27`,
  `:62-79`). There is no contained **write**.
- Discovery lists only regular files (`Dirent.isFile()`), so symlinks are never discovered
  (`server/src/adapters/docs/fs-document-source.ts:19-24`); new clones check symlinks out as text files
  (`server/src/adapters/git/simple-git.ts:193-197`).
- Clones are read-only mirrors: `POST /repos/:id/resync` runs `git reset --hard origin/<branch>`
  (`server/src/modules/repo-intel/routes.ts:44-53` → `server/src/modules/repo-intel/service.ts:145-153` →
  `server/src/adapters/git/simple-git.ts:213-225`), which discards any working-tree edit. `POST /repos/:id/refresh`
  only fetches (`server/src/modules/repos/service.ts:114-118`, `server/src/adapters/git/simple-git.ts:184-188`) and
  keeps working-tree edits.
- Every failed mutation is toasted globally unless it sets `meta: { inlineError: true }`
  (`client/src/lib/providers.tsx:43-48`; `client/INSIGHTS.md:104-108`).

**Why now:** the user wants the design's `Preview | Edit` toggle (design: `3.png`) so a project rule can be fixed in
place and picked up by the next review without leaving DevDigest.

**Accepted consequence (decided by the user):** Save writes into the repo **clone's working tree**. The edit is never
committed or pushed, and the next resync to upstream replaces it. The UI states this (AC-6).

**Packages affected:** `server` (contained write, save route, conflict check), `client` (toggle, editor, Save/Cancel,
dirty-state guard, cache refresh), both `vendor/shared` copies (contracts). `reviewer-core`: no change. `mcp`: impact
check only (no file in `mcp/src` references project context).

**Designs:**
- `design: 3.png` — Project Context page header: `public-api.md` followed by a `Preview | Edit` segmented toggle,
  Preview active.
- `design: 4.png` — current implementation: path line, "Used by 0 agents · 0 skills", markdown preview, no toggle.

**Design ↔ decision alignment:**
- Scope is only Edit + Save of an existing discovered document. The design's `+`, new-folder and upload buttons, the
  coverage ring and the "Indexed" counter stay out (user decision; parent non-goals).
- The design shows no editor, dirty, saving, error, conflict, too-large or "not editable" states; they are specified in
  AC-3…AC-20 and EC-1…EC-24.

## Goals / Non-goals

**Goals**
1. A user switches a selected document between Preview (default) and Edit, changes the raw markdown and saves it to the
   clone working tree (AC-1…AC-12, AC-20…AC-23).
2. A save never silently overwrites a newer version of the file and an accidental in-page action or reload never
   silently drops an unsaved draft (AC-14…AC-17, AC-24, AC-25).
3. The user is told that the edit lives only in the local clone, survives Refresh and is replaced by Resync (AC-6,
   AC-39).
4. A save can write only an existing, currently discovered `.md` document inside the clone, at most 64 KiB, UTF-8,
   atomically, keeping the file mode (AC-23, AC-26…AC-33, AC-40).
5. After a save, the list, tokens, excerpt, "Used by" and both Context tabs show current values; future runs use the
   saved text; existing run snapshots stay unchanged (AC-11, AC-37, AC-38).

**Non-goals**
- Creating, uploading, renaming, moving or deleting documents or folders; the coverage ring; the "Indexed" counter.
- Committing, pushing or opening a PR with the edit; keeping the edit across a resync.
- Editing from the agent/skill Context tabs or the trace drawer; an MCP tool for editing.
- Editing documents larger than 64 KiB or not valid UTF-8 (AC-4, AC-29).
- An "Overwrite anyway" action on conflict (AC-15).
- Intercepting app-shell navigation (sidebar, breadcrumbs, repo switcher) with an unsaved draft (EC-17).
- Preserving CRLF line endings or a UTF-8 BOM (EC-14).
- A rich editor (syntax highlighting, split view, live side-by-side preview); real-time multi-user editing or merge.
- Any LLM-assisted editing (NFR-2).
- Changing discovery, attachments, effective-set resolution, the prompt section or the snapshot format of F002.
- **Deferred:** a "modified locally" badge in the tree (needs a git-status port; separate future spec).

## User stories

- **US-1** As a reviewer-owner, I want to switch an open document from Preview to Edit, change its markdown and save
  it, so that I can fix a project rule without leaving DevDigest.
- **US-2** As a reviewer-owner, I want to be told that my edit is stored only in the local clone and is lost on the next
  resync, so that I never assume it reached git.
- **US-3** As a reviewer-owner, I want a save never to overwrite a version I have not seen and an unsaved draft never to
  disappear silently, so that I do not lose work or someone else's change.
- **US-4** As a reviewer-owner, I want the next reviews to use the saved text while past run traces keep the text they
  used, so that runs stay auditable.
- **US-5** As a workspace owner running DevDigest locally, I want saves confined to discovered documents inside the
  clone, so that the editor cannot write anywhere else on my machine.

## Acceptance criteria (EARS)

"Loaded text" below means the loaded document's `content` with line endings normalised (`\r\n` and lone `\r` → `\n`),
because the browser's text field always holds `\n` line endings.

### Toggle, editor and states (client)

- **AC-1** (US-1) WHILE a document is selected on the Project Context page, the page shall show, next to the document
  path, a two-option toggle labelled `context.mode.preview` ("Preview") and `context.mode.edit` ("Edit") that exposes
  the active option as pressed.
- **AC-2** (US-1) WHEN the user selects a document in the tree, the page shall open it in Preview mode.
- **AC-3** (US-1) WHEN the user activates Edit, the page shall replace the preview with a multi-line plain-text editor
  whose accessible name contains the document path, whose value is the loaded text, and which receives keyboard focus.
- **AC-4** (US-1) IF the selected document's `content` or `content_hash` is `null` (larger than 64 KiB or unreadable)
  or the document request is loading or has failed, THEN the page shall disable the Edit option, and for a `null`
  `content`/`content_hash` give it the accessible description `context.editor.notEditable`.
- **AC-5** (US-1, US-5) The editor shall show the document text as plain text only: no markdown or HTML rendering and
  no active links inside the editor.
- **AC-6** (US-2) WHILE Edit mode is active, the page shall show above the editor the persistent notice
  `context.editor.localOnlyNotice`: "Saved only to the local clone of <owner/name> — not committed to git. Refresh keeps
  your edit; Resync replaces it with the upstream version. New reviews that use this document will read the saved
  text."
- **AC-7** (US-1) The page shall enable Save only WHILE the draft differs from the loaded text, its UTF-8 size is at
  most 65,536 bytes and no save request for this document is in flight.
- **AC-8** (US-3) WHILE the draft differs from the loaded text, the page shall show the marker `context.editor.unsaved`
  next to the toggle.
- **AC-9** (US-1) WHEN the user clicks Save, the client shall send `PUT /repos/:id/context/file` with `path`, the draft
  as `content` and the loaded document's `content_hash` as `expected_hash`, and label the button `context.editor.saving`
  until the response arrives.
- **AC-10** (US-1) WHEN a save succeeds, the page shall replace the loaded document with the response, switch to
  Preview showing the saved text and show the success toast `context.editor.saved`.
- **AC-11** (US-4) WHEN a save succeeds, the client shall write the response into the `contextDoc(repoId, path)` cache
  entry and invalidate `context(repoId)`, `contextUsage(repoId, path)`, the `agentContextAll()` prefix and the
  skill-context prefix (`client/src/lib/hooks/keys.ts:20-39`), so that `≈ tokens`, excerpts and totals show the new
  values without a page reload.
- **AC-12** (US-1, US-3) WHEN the user clicks Cancel in Edit mode, the page shall discard the draft and show the loaded
  text in Preview.
- **AC-13** (US-1, US-5) IF the draft's UTF-8 size exceeds 65,536 bytes, THEN the page shall show
  `context.editor.tooLarge` with the current size in KiB next to the Save button (which AC-7 keeps disabled).
- **AC-14** (US-3) IF a save fails with a network error, HTTP 400, 404, 422 or 5xx, THEN the page shall keep Edit mode
  and the draft unchanged and show exactly one error toast whose text is chosen by `error.code`
  (`context.editor.saveError.<code>` for `invalid_context_path`, `context_doc_not_found`, `context_doc_too_large`,
  `context_doc_not_editable`, `invalid_context_content`, `context_doc_write_failed`; fallback
  `context.editor.saveError.generic`), with the save mutation marked `meta: { inlineError: true }` so the global
  mutation toast does not repeat it.
- **AC-15** (US-3) IF a save returns HTTP 409 with `error.code` `context_doc_conflict`, THEN the page shall keep the
  draft, show no toast and show the inline banner `context.editor.conflict` with exactly two actions: "Reload latest"
  (after a confirmation, discards the draft and refetches the document) and "Copy my text" (copies the draft to the
  clipboard).
- **AC-16** (US-3) WHILE the draft differs from the loaded text, WHEN the user selects another document or clicks
  Refresh, the page shall ask for confirmation with `context.editor.discardConfirm` and keep the draft and the current
  document if the user declines.
- **AC-17** (US-3) WHILE the draft differs from the loaded text, the page shall make the browser show its native
  leave-page confirmation on reload or tab close (`beforeunload`).
- **AC-18** (US-1) WHILE a draft differs from the loaded text and the user switches to Preview, the page shall render
  the draft through the same sanitising markdown renderer as F002/AC-4 and keep the draft for Edit.
- **AC-19** (US-1) The toggle, editor, Save and Cancel controls shall be reachable and operable with the keyboard alone
  (Tab / Shift+Tab, Enter or Space on buttons) and have accessible names from `client/messages/en/context.json`.
- **AC-20** (US-1) WHEN the focus is in the editor and the user presses Ctrl+S (Windows/Linux) or Cmd+S (macOS), the
  editor shall prevent the browser's "save page" dialog and trigger the same save as AC-9 through the same in-flight
  guard as the Save button (no request while Save is disabled or a save is in flight; no document-level key listener).

### Save route (server)

- **AC-21** (US-3) WHEN `GET /repos/:id/context/file` returns a document with non-null `content`, the response shall
  include `content_hash`, the lowercase hex SHA-256 of the same byte buffer that was decoded into `content`; for
  `content: null` it shall be `null`.
- **AC-22** (US-1) WHEN the API receives `PUT /repos/:id/context/file` for a currently discovered document whose current
  bytes hash to `expected_hash`, the API shall write exactly the UTF-8 encoding of `content` (no line-ending or BOM
  transformation; empty `content` allowed) and respond HTTP 200 with the `SpecFile` recomputed from the written bytes
  (`size`, `tokens`, `excerpt`, `content`, `content_hash`).
- **AC-23** (US-4, US-5) The API shall create a temporary file with a random name that never matches the discovery glob
  in the target's directory with exclusive-create semantics and the target's mode bits, write the bytes, `lstat` the
  target again and require a regular file, then rename the temporary file over the target, so that concurrent readers
  see either the complete old or the complete new bytes, the target keeps its mode bits and no temporary file remains
  after success or failure (no `fsync`: crash durability is not a goal of this local-first editor).
- **AC-24** (US-3) IF the SHA-256 of the file's current bytes, re-read under the lock of AC-25, differs from
  `expected_hash` (changed by a resync, another tab or an external editor since it was loaded), THEN the API shall
  respond HTTP 409 with `error.code` `context_doc_conflict` and leave the file unchanged.
- **AC-25** (US-3) The API shall hold an in-process lock keyed `<repoId>:<path>` around the hash re-read, the write and
  the rename of a save and release it in every outcome, so that of two concurrent saves with the same `expected_hash`
  exactly one succeeds and the other receives HTTP 409 `context_doc_conflict` (single API process assumed).
- **AC-26** (US-5) IF the `path` is empty, absolute, contains `..`, a NUL byte or `\`, or does not end in `.md`, THEN
  the API shall respond HTTP 400 with `error.code` `invalid_context_path` and write nothing.
- **AC-27** (US-5) IF `realpath(target)` differs from `resolve(realpath(cloneRoot), path)` (a symlink anywhere on the
  path, or a path outside the clone) or the target is not a regular file, THEN the API shall respond HTTP 400 with
  `error.code` `invalid_context_path` and write nothing anywhere.
- **AC-28** (US-5) IF the UTF-8 encoding of `content` is larger than 65,536 bytes, THEN the API shall respond HTTP 400
  with `error.code` `context_doc_too_large` and write nothing.
- **AC-29** (US-5) IF the document's current file is larger than 65,536 bytes or is not valid UTF-8, THEN the API shall
  respond HTTP 400 with `error.code` `context_doc_not_editable` and write nothing.
- **AC-30** (US-5) IF `content` contains an unpaired UTF-16 surrogate (cannot be encoded as well-formed UTF-8), THEN
  the API shall respond HTTP 400 with `error.code` `invalid_context_content` and write nothing.
- **AC-31** (US-5) IF the repo does not exist or belongs to another workspace, THEN the API shall respond HTTP 404 and
  write nothing (as F002/AC-42).
- **AC-32** (US-5) IF the repo has no clone, THEN the API shall respond with the existing `repo_not_cloned` error
  (`server/src/modules/project-context/service.ts:31`) and write nothing.
- **AC-33** (US-5) IF creating, writing or renaming the file fails (e.g. `EACCES`, `ENOSPC`, `EROFS`), THEN the API
  shall respond HTTP 500 with `error.code` `context_doc_write_failed` and a fixed message (never the underlying error's
  message, which contains the absolute path), and the target file shall keep its previous bytes.
- **AC-34** (US-5) WHEN a save ends, the API shall write one log line through the request logger at service level with
  repo id, repo-relative path, byte size and outcome (`saved` | error code), with no document text, no absolute clone
  path and no logger bound to the clone path.
- **AC-35** (US-4) WHEN a save succeeds, the API shall leave attachments, agent and skill versions and the set of
  discovered paths unchanged.
- **AC-36** (US-4) A save shall issue zero LLM and embedding requests and enqueue no job.
- **AC-40** (US-5) IF the `path` passes AC-26 but is not a currently discovered document of the repo (F002/AC-1, AC-2),
  THEN the API shall respond HTTP 404 with `error.code` `context_doc_not_found` (same status as the single-file read)
  and write nothing.

### Effect on runs and history

- **AC-37** (US-4) WHEN a review run starts after a successful save of an attached document, the run's project-context
  snapshot shall contain the saved text for that path.
- **AC-38** (US-4) WHEN the trace of a run that finished before the save is opened, the drawer shall show the snapshot
  text stored at run time (F002/AC-37), not the saved text.
- **AC-39** (US-2) WHEN a repo is resynced, the git adapter shall reset the clone working tree with
  `git reset --hard origin/<default branch>` (the documented basis of the AC-6 notice;
  `server/src/adapters/git/simple-git.ts:223-224`).

## Edge cases

| ID | Situation | Expected behaviour | Covering AC |
|---|---|---|---|
| EC-1 | Resync changes the file between load and Save | 409 `context_doc_conflict`; draft kept; banner, no toast | AC-24, AC-15 |
| EC-2 | Same document edited in two browser tabs | First Save wins; second gets 409 and keeps its draft | AC-24, AC-25, AC-15 |
| EC-3 | Double click on Save / Ctrl+S held | One in-flight guard for button and shortcut; server serialises per path | AC-7, AC-20, AC-25 |
| EC-4 | File deleted or renamed upstream before Save | 404 `context_doc_not_found`; draft kept; one error toast | AC-40, AC-14 |
| EC-5 | Save during a running review that reads the same document | Run reads the whole old or whole new text once; snapshot records it | AC-23, AC-37 |
| EC-6 | Resync after a successful Save | Edit replaced by upstream; the notice already said so | AC-6, AC-39 |
| EC-7 | `POST /repos/:id/refresh` (fetch only) after Save | Edit kept (no reset, `simple-git.ts:184-188`); the notice says so | AC-6 |
| EC-8 | Draft pasted above 64 KiB | Size message, Save disabled; server rejects anyway | AC-13, AC-7, AC-28 |
| EC-9 | Document > 64 KiB or not UTF-8 (`content`/`content_hash` null) | Edit disabled with description; server refuses | AC-4, AC-29 |
| EC-10 | Symlink in an old clone (pre `core.symlinks=false`) or ancestor dir swapped for a symlink | 404 (not discovered) or 400; nothing written outside the clone | AC-40, AC-27, AC-23 |
| EC-11 | Draft contains prompt-injection text or a fake `</untrusted>` | Stored as typed; runs still wrap it as untrusted (F002/AC-26, AC-27) | AC-5, AC-37 |
| EC-12 | Draft contains `<script>` or raw HTML | Editor shows it as text; preview sanitised | AC-5, AC-18 |
| EC-13 | Save of an empty document | Allowed; 0 tokens; still included in runs | AC-22 |
| EC-14 | Original file uses CRLF line endings or a UTF-8 BOM | Opening Edit is not "dirty"; a saved file has LF endings and no BOM | AC-7, AC-8, AC-22 |
| EC-15 | Selecting another document or Refresh with a dirty draft | Confirm; decline keeps the draft | AC-16 |
| EC-16 | Browser reload / tab close with a dirty draft | Native leave-page prompt | AC-17 |
| EC-17 | Sidebar, breadcrumb or repo-switcher navigation with a dirty draft | Not intercepted; the draft is lost (non-goal) | AC-17 |
| EC-18 | Disk full / read-only clone directory | 500 `context_doc_write_failed` with fixed message; file unchanged; draft kept | AC-33, AC-14 |
| EC-19 | Repo not cloned | Page shows F002 not-cloned state, no editor; API `repo_not_cloned` | AC-32 |
| EC-20 | Repo id of another workspace | 404, nothing written | AC-31 |
| EC-21 | Attached document saved | "Used by" unchanged; tab tokens/totals change after invalidation | AC-11, AC-35 |
| EC-22 | Working tree becomes dirty in git | PR diffs compare commits (`simple-git.ts:232-234`); repo-intel indexes only `.ts/.tsx/.js/.jsx/.mjs/.cjs` (`repo-intel/pipeline/walk.ts:7`): no reindex, no effect | AC-36 |
| EC-23 | Offline / network error on Save | Draft kept; one error toast; Save retryable | AC-14 |
| EC-24 | Content with unpaired surrogates or a malformed body sent by a non-UI client | 400 `invalid_context_content`; malformed body 422 | AC-30, AC-14 |

## Non-functional requirements

- **NFR-1 Limits:** document content ≤ 65,536 bytes UTF-8 (same `MAX_DOC_BYTES` as F002,
  `server/src/modules/project-context/constants.ts:4`); JSON request body stays under the server's 1 MiB `bodyLimit`
  (`server/src/app.ts:50`) even with worst-case JSON escaping.
- **NFR-2 Cost:** zero LLM or embedding requests per save (AC-36).
- **NFR-3 Latency (target, not verified by tests):** a save of a 64 KiB document completes server-side (hash check +
  write + rename + recompute) within 500 ms p95 on a local disk.
- **NFR-4 Accessibility:** WCAG 2.1 AA contrast in dark and light themes (theme CSS variables only); keyboard-only
  operation (AC-19, AC-20); focus moves into the editor on Edit (AC-3) and stays on a visible control after Save/Cancel.
- **NFR-5 i18n:** every new UI string lives in `client/messages/en/context.json`; the existing values of
  `context.mode.preview|edit` become "Preview" / "Edit" to match the design.
- **NFR-6 Observability:** one log line per save (AC-34); no document text and no absolute paths in logs, error
  messages or toasts (AC-33).
- **NFR-7 Contract compatibility:** `SpecFile.content_hash` is additive and nullish; the save input is a new contract;
  both `vendor/shared` copies byte-identical.
- **NFR-8 Editor performance:** Edit mode renders no markdown per keystroke (plain text field only).
- **NFR-9 Deployment assumption:** one API process per clone directory (local-first); the AC-25 lock is not shared
  across processes.

## Dependencies and rollout

1. **Contracts** — in one change, both `server/src/vendor/shared` and `client/src/vendor/shared`, byte-identical, with
   the `index.ts` exports, `scripts/check-contracts.sh` green:
   - `contracts/platform.ts`: `SpecFile` gains `content_hash` (64 lowercase hex characters, nullish; set only by the
     single-file routes).
   - `contracts/project-context.ts`: new `SaveContextDocumentInput` `{ path, content, expected_hash }`; `path` uses the
     same rule as `ContextFileQuery.path` (1..1024 characters,
     `server/src/vendor/shared/contracts/project-context.ts:42`); `expected_hash` 64 lowercase hex; `content` string.
     The response is `SpecFile`.
2. **server**
   - `DocumentSource.readText` success result gains `hash` (SHA-256 of the same buffer that is decoded;
     `server/src/modules/project-context/ports.ts:7-9`); `resolveForRun` and `buildList` ignore it.
   - Contained write next to the contained read (`server/src/platform/contained-read.ts`), exposed through
     `DocumentSource`: strict realpath equality (AC-27), exclusive-create temporary file with the target's mode,
     `lstat` re-check, rename (AC-23).
   - `ProjectContextService` save use case: path syntax (AC-26) → repo scope (AC-31) → clone (AC-32) → discovery
     (AC-40) → size/encoding checks (AC-28…AC-30) → lock (AC-25) { hash re-read (AC-24), write + rename } → recompute
     via the existing token estimator → log (AC-34).
   - `PUT /repos/:id/context/file` route. No DB migration, no new table or column.
3. **client** — save mutation hook in `src/lib/hooks/context.ts` with `meta: { inlineError: true }` and the cache
   updates of AC-11 (data only through hooks); toggle, editor, notice, conflict banner and guards in
   `ProjectContextView`; new i18n keys.
4. **reviewer-core:** no change. **mcp:** no change; run `npm run typecheck` in `mcp/` to confirm the additive contract.
5. **Rollout:** no feature flag. **Rollback:** revert client → server; the contract change is additive, so stored data
   and old clients are unaffected. Edits already saved stay in clones until the next resync.

## Verification

| AC | Level | Where | Fixture / precondition |
|---|---|---|---|
| AC-1 | unit | client `ProjectContextView.test.tsx` | mocked list + document |
| AC-2 | unit | client `ProjectContextView` | select doc A, edit, cancel, select doc B |
| AC-3 | unit | client `ProjectContextView` | content with `# H` and `<b>`; assert editor value + focus |
| AC-4 | unit | client `ProjectContextView` | `content: null`; `content_hash: null`; loading; failed request |
| AC-5 | unit | client `ProjectContextView` | content with a link and `<script>`; no anchor/script in editor |
| AC-6 | unit | client `ProjectContextView` | Edit mode; notice text with repo full name |
| AC-7 | unit | client `ProjectContextView` | pristine / dirty / >64 KiB / in-flight; CRLF content opened in Edit stays pristine |
| AC-8 | unit | client `ProjectContextView` | type a character → marker; revert → marker gone; CRLF fixture shows no marker |
| AC-9 | unit | client `ProjectContextView` + hook | fetch mock asserts body `{path, content, expected_hash}`; never-resolving request shows "Saving…" |
| AC-10 | unit | client `ProjectContextView` | 200 response with new content; success toast |
| AC-11 | unit | client hook `context.ts` | `setQueryData` + invalidate spies for the four keys/prefixes |
| AC-12 | unit | client `ProjectContextView` | dirty draft → Cancel; CRLF fixture |
| AC-13 | unit | client `ProjectContextView` (+ helper for UTF-8 byte size) | multibyte text just under / over 65,536 bytes |
| AC-14 | unit | client `ProjectContextView` | 400 per code, 404, 422, 500, network reject (error routes as functions, `client/INSIGHTS.md:53-55`); exactly one toast |
| AC-15 | unit | client `ProjectContextView` | 409 `context_doc_conflict`; no toast; clipboard mock; reload refetch spy |
| AC-16 | unit | client `ProjectContextView` | dirty draft → select other doc / Refresh; confirm and decline |
| AC-17 | unit | client `ProjectContextView` | `beforeunload` listener present only while dirty |
| AC-18 | unit | client `ProjectContextView` | dirty draft with `<script>` → Preview shows sanitised draft |
| AC-19 | unit | client `ProjectContextView` | keyboard-only flow with user-event (Tab, Enter, Space) |
| AC-20 | unit | client `ProjectContextView` | Ctrl+S and Meta+S in editor → one request, `preventDefault`; second press in flight → no request; keydown outside editor → nothing |
| AC-21 | integration | server `*.it.test.ts` | clone fixture; hash equals SHA-256 of bytes; oversized doc → null |
| AC-22 | integration | server | save (incl. empty content) then re-read file bytes and list (tokens/excerpt changed) |
| AC-23 | unit | server contained write | target mode `0640` kept; injected rename failure → original bytes kept, no temp file; temp name not `.md`; target swapped for a symlink before rename → refused |
| AC-24 | integration | server | modify file on disk after GET, then PUT with old hash |
| AC-25 | integration | server | two parallel PUTs with the same hash → one 200, one 409; lock released after a failing save |
| AC-26 | integration | server | empty, absolute, `..`, NUL, `\`, `.txt` path |
| AC-27 | unit | server contained write | temp clone with symlinked file and symlinked ancestor dir pointing outside |
| AC-28 | integration | server | content of 65,537 bytes (multibyte) |
| AC-29 | integration | server | existing file > 64 KiB; existing non-UTF-8 file |
| AC-30 | unit | server service | content with lone `\ud800` |
| AC-31 | integration | server | repo of another workspace; unknown repo id |
| AC-32 | integration | server | repo row without a clone |
| AC-33 | unit | server service with a failing `DocumentSource` fake | `ENOSPC` with an absolute path in `err.message`; response message fixed |
| AC-34 | unit | server service with a logger spy | success and failure; no content, no absolute path in log args |
| AC-35 | integration | server | attachments + agent/skill version before/after save |
| AC-36 | integration | server, mock LLM/embedder from `server/src/adapters/mocks.ts` | call counters and job queue unchanged |
| AC-37 | integration | server (one review run with mock LLM) | attached doc saved, then run; snapshot text contains saved text |
| AC-38 | integration | server (trace route) | run, then save, then read trace |
| AC-39 | unit | server git adapter | spy on `reset`; `sync()` calls it with `['--hard', 'origin/<branch>']` |
| AC-40 | integration | server | well-formed `.md` path not discovered (missing file, file outside `specs/docs/insights`) |

## Inputs and provenance

| Input | Source | Owner module | Format / contract | Trust |
|---|---|---|---|---|
| Draft text (`content`) | user typing in the client editor → `PUT /repos/:id/context/file` | server project-context module | `SaveContextDocumentInput` (`contracts/project-context.ts`, both copies) | **untrusted** user/repo text |
| `path` | client (selected tree item) → save request | server project-context module (syntax, then current discovery) | repo-relative string, `ContextFileQuery` rule | **untrusted**, validated (AC-26, AC-27, AC-40) |
| `expected_hash` | `content_hash` from `GET /repos/:id/context/file` | server project-context module | 64 lowercase hex | untrusted, only compared |
| `content_hash` | `DocumentSource.readText` `hash` (same buffer as `content`) | server adapter → service → `SpecFile` (`contracts/platform.ts`) | 64 lowercase hex, nullish | derived |
| Repo id | URL path | server (`findRepo` workspace scope, `server/src/modules/project-context/ports.ts:19`) | uuid | re-checked (AC-31) |
| Current file bytes | clone working tree (`FsDocumentSource`, `server/src/adapters/docs/fs-document-source.ts:33-47`) | server adapter behind `DocumentSource` | bytes ≤ 64 KiB | **untrusted** repo content |
| Discovered paths | `discover()` (`server/src/adapters/docs/fs-document-source.ts:11-30`) | server adapter | `{path, size}[]` | derived |
| Token estimate / excerpt | tokenizer adapter + `buildExcerpt` (`server/src/modules/project-context/helpers.ts:16-29`) | server | `SpecFile` | derived |
| Save response | API → client hook | client `src/lib/hooks/context.ts` (cache keys `client/src/lib/hooks/keys.ts`) | `SpecFile` | trusted shape, untrusted text |
| API errors | API → client | all routes; global toast skipped via `meta.inlineError` (`client/src/lib/providers.tsx:43-48`) | `ApiErrorBody` (`server/src/vendor/shared/contracts/platform.ts:281-288`) | trusted |
| Request logger | Fastify request | server service (AC-34) | log line: repo id, path, bytes, outcome | trusted |
| Active repo full name (notice) | app shell (`client/src/lib/repo-context.tsx`) | client | `Repo` | trusted display |
| Review run read of saved doc | clone working tree at run start (F002/AC-25) | server reviews → project-context `resolveForRun` (`server/src/modules/project-context/service.ts:130-162`), ignores `hash` | `{path, text}` | untrusted, wrapped |
| MCP | — | mcp | no new tool; types-only `@devdigest/shared` | n/a |

## Untrusted inputs

- **Draft content:** validated by Zod (string), byte limit 65,536 (AC-28), well-formed UTF-8 (AC-30); written byte for
  byte (AC-22). Shown in the editor as plain text (AC-5); preview uses the sanitising renderer with raw HTML disabled
  (F002/AC-4, `client/INSIGHTS.md:199`). In review runs it stays untrusted data inside `<untrusted>` blocks
  (F002/AC-26, AC-27) — never instructions.
- **Path:** syntactic checks (AC-26), must be currently discovered (AC-40), `realpath` equality so no symlink anywhere
  on the path (AC-27), regular file re-checked right before rename (AC-23). Malformed bodies (wrong types, bad hash
  format, path length) are rejected by the global Zod handler with HTTP 422 (`server/INSIGHTS.md:107-108`); semantic
  refusals use `AppError` 400/404.
- **`expected_hash`:** compared only, never used to build a path.
- **Repo id:** workspace ownership re-checked on every request (AC-31).
- **Logging and errors:** repo id, relative path, byte size and outcome only (AC-34); the 500 message is fixed and never
  echoes the fs error (AC-33). No secrets are read or written: only discovered `.md` files under `specs/`, `docs/`,
  `insights/` are writable.

## Open questions

None open.

**Decisions (user, 2026-12-08, via the main session):** Q1 conflict → inline banner "Reload latest" / "Copy my text",
no overwrite (AC-15); Q2 guard → confirm on in-page document switch and Refresh plus `beforeunload`, app-shell
navigation not intercepted (AC-16, AC-17, EC-17); Q3 Preview renders the unsaved draft, Save switches to Preview
(AC-10, AC-18); Q4 persistent inline notice in Edit (AC-6), "modified locally" badge deferred; Q5 Ctrl/Cmd+S in scope,
editor-local (AC-20); Q6 normalise to LF without BOM, server writes `content` as given (AC-22, EC-14); Q7 empty
document allowed (AC-22, EC-13). Review fixes D1–D10 and the scope trims (AC-33, AC-34, AC-37, AC-39, NFR-3) are
applied; AC-40 was added to keep AC-1…AC-39 numbering stable.
