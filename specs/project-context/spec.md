# Spec: Project Context — manually attached project documents in the review prompt
Spec ID: F002
Parent: none
Created: 2026-12-08
Status: approved
Supersedes: none

## Problem and user

**User:** a reviewer-owner who configures DevDigest agents and skills for a repository and
wants reviews checked against the project's own specs, architecture docs and incident notes.

**Today:**
- The engine already has a `## Project context` slot for untrusted spec text
  (`reviewer-core/src/prompt.ts:79-80`, `:143-146`, `:215-221`; documented in
  `docs/agent-prompts/README.md:44`), but no caller fills it: `run-executor` never passes
  `specs` to `reviewPullRequest` (`server/src/modules/reviews/run-executor.ts:222-252`) and
  always writes `specs_read: []` (`run-executor.ts:326`, `:477`).
- The run trace contract has `specs_read: string[]` and `prompt_assembly.specs` as one joined string
  (`server/src/vendor/shared/contracts/trace.ts:44`, `:91`; joined in `reviewer-core/src/prompt.ts:143-146`), so a
  per-document split of the text is not recoverable today. The trace drawer renders a "Specs read" row and a
  "Project context (dynamic)" prompt block only when `specs` is non-null
  (`client/src/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer/_components/TraceBody/TraceBody.tsx:39-44`, `:85-86`;
  `client/messages/en/runs.json:35`, `:50`) — both always empty. Other prompt sections already use
  `PromptBlock` (copy + expand) and `PromptModalBody` in the same drawer.
- The client has a hook for `GET /repos/:id/context` returning `SpecFile[]` and
  `POST /repos/:id/context/reindex` (`client/src/lib/hooks/core.ts:135-148`; `SpecFile` in
  `server/src/vendor/shared/contracts/platform.ts:249-255`) and i18n strings for a Project Context page
  (`client/messages/en/context.json`), but there is no page route (no `page.tsx` under a `context`
  segment in `client/src/app`) and no server route serving `/context`.
- Agents and skills are **workspace-scoped**, not repo-scoped (`server/src/db/schema/agents.ts:8-12`,
  `server/src/db/schema/skills.ts:16-22`); documents live in a **repo** clone
  (`server/src/db/schema/repos.ts:16`). No table links an agent or skill to a document.
- The app shell's active repo is resolved as: `:repoId` in the URL path, else the last chosen repo stored in
  `localStorage` (`dd-repo`), else the first repo from the API (`client/src/lib/repo-context.tsx:1-2`, `:31`, `:40`, `:47-49`).
- Agent editor tabs are `config` and `skills` only (`client/src/app/agents/[id]/_components/AgentEditor/constants.ts:11-14`);
  skill detail tabs are Config · Preview · Stats · Versions (`client/src/app/skills/_components/SkillDetail/SkillDetail.tsx:2`).
- Repo clones are read-only mirrors reset to upstream on sync (`server/src/adapters/git/simple-git.ts:213-225`),
  so edits made inside a clone would be lost.

**Why now:** roadmap M5 "Project Context Folder" (`README.md:87`). Reviewers miss project-specific
invariants (e.g. "module `api/` must not import `db/` directly") because the prompt never contains them.

**Packages affected:** `server` (discovery, attachments, run-time read, trace snapshot),
`reviewer-core` (per-document rendering of the project-context section), `client` (Project Context page, agent and
skill Context tabs, trace drawer section), both `vendor/shared` copies (contracts), `mcp` (impact check only).

**Designs:**
- `design: images/3.png` — Agent run drawer, trace tab: Configuration ("Specs read"), Stats, Prompt assembly.
- `design: images/4.png` — Skills Lab › Skills › pr-quality-rubric › Context ("Project context to use", "Serializes as").
- `design: images/5.png` — Skills Lab › Agents › Security Reviewer › Context ("2 of 7 attached", drag-reorder, "≈ 317 tokens").
- `design: images/6.png` — Project Context page (file tree, Preview/Edit, "Used by 3 agents", coverage ring, "Indexed: 12 files · 1,240 chunks").
- `design: images/11.png` — "Project context — attached specs (untrusted)" modal: search field, text, Copy.

**Design ↔ decision alignment** (decided by the user, simplest option each time):
- The page is view-only: the design's Edit toggle and new-file / new-folder / upload buttons are dropped.
- The coverage ring and "Indexed: N files · N chunks" figure are dropped; only "Used by N agents · M skills" stays.
- The refresh button (circle arrow) on the page stays: it re-reads the documents.
- Discovery uses one fixed glob; there is no per-repo glob setting. No token budget, no `over_budget` state, no
  automatic exclusion by size of the total: `≈ tokens` is shown for information only.
- The Context tabs have no repo selector: they use the app shell's active repo and show a scope hint (AC-19).
- The eye icon in a Context tab opens an accordion with a short excerpt (AC-11), not a modal.
- The skill tab's "Serializes as" block in the design shows `## Project specifications` with paths only; the UI
  shall show the real serialization (`## Project context` + `Document: <path>` lines, AC-17).
- The trace "expand" opens a modal with a search field and Copy, as in `images/11.png` (AC-34, AC-35); the section
  label becomes exactly `Project Context — Attached Specs` plus a separate "untrusted" badge, in real prompt order.
- The designs show no loading, error, skipped-document or "none attached" states; they are specified in
  AC-7, AC-8, AC-9, AC-23, AC-36 and EC-11.

## Goals / Non-goals

**Goals**
1. A user sees every project `.md` document found under `specs/`, `docs/` and `insights/` (also inside
   dot-directories) with type and estimated token count, on a view-only Project Context page (AC-1…AC-9).
2. A user attaches, detaches and orders documents **only through the Agent Context tab and the Skill Context
   tab**, for the active repo, and sees per-document and total token estimates (AC-10…AC-23).
3. Every review run includes the effective attached documents (agent + its enabled skills, no duplicates)
   as untrusted text under `## Project context`, with no extra LLM call (AC-24…AC-30).
4. Every new run records an immutable snapshot of the executed context, visible in the trace under
   `Project Context — Attached Specs` with per-document paths, token counts and exact text (AC-31…AC-38).
5. Missing or unreadable documents are skipped and recorded, before and after a run (AC-23, AC-30, AC-33).

**Non-goals**
- Attaching or detaching documents from the Project Context page; the page only shows "Used by" counts.
- Automatic selection of relevant documents from PR content (separate future feature).
- Editing, creating, uploading, renaming or deleting documents from the UI (view-only page).
- The coverage ring and any "indexed files / chunks" figure.
- A configurable per-repo glob; a total token budget; truncating or auto-excluding documents by total size.
- Embeddings, chunking or semantic search of documents; documents are injected whole.
- Reading documents from the PR head revision.
- A repo selector inside the Context tabs; workspace-wide (all-repo) attachments. Every attachment belongs to one repo.
- Attachment changes creating a new agent or skill version (AC-43).
- Exact provider-side token counts (estimates only, NFR-5).
- Changing `INJECTION_GUARD` (`reviewer-core/AGENTS.md` "Do not touch").
- Showing a "not recorded" state for legacy runs (the section is hidden, AC-38).
- Any MCP tool change.

## User stories

- **US-1** As a reviewer-owner, I want to browse all project documents found in the repo with their type and
  estimated tokens, so that I know what context is available.
- **US-2** As a reviewer-owner, I want to attach, detach and order documents on an agent for the active repo and see
  the token estimate, so that I control what every run of that agent on that repo reads.
- **US-3** As a reviewer-owner, I want to attach documents to a skill for the active repo, so that every agent using
  the skill inherits them without per-agent setup.
- **US-4** As a reviewer-owner, I want the attached documents read from the project at run start and added to the
  prompt as untrusted data, so that the reviewer checks the PR against project rules without being steerable by them.
- **US-5** As a reviewer-owner, I want the run trace to show which documents were read, their token counts and the
  exact text sent, so that I can audit what the model saw.
- **US-6** As a reviewer-owner, I want that record to stay as it was at run time, so that later file changes do not
  rewrite history.
- **US-7** As a reviewer-owner, I want missing or unreadable documents skipped and reported explicitly, so that I never
  assume a rule was applied when it was not.

## Acceptance criteria (EARS)

### Discovery and the Project Context page (view-only)

- **AC-1** (US-1) WHEN a client requests the document list of a cloned repo, the API shall return every regular
  file of the clone's default-branch working tree that matches the fixed glob `**/{specs,docs,insights}/**/*.md`, each
  item with `path` (repo-relative, `/`-separated), `type` (`specs` | `docs` | `insights` | `other`: the name of the
  nearest ancestor directory equal to `specs`, `docs` or `insights`, else `other`), `size` (bytes), `tokens` (AC-22)
  and `excerpt` (AC-11), sorted by `path`; an item larger than 64 KiB carries `too_large: true` and its Context-tab
  checkbox is disabled.
- **AC-2** (US-1) The API shall match the glob inside dot-directories (e.g. `.devdigest/specs/public-api.md` is listed)
  and shall never list files under `node_modules`, `dist`, `build`, `coverage`, `.next`, `out`, `vendor` or `.git`.
- **AC-3** (US-1) IF the repo has no clone yet, THEN the API shall answer the document-list request with the standard
  API error body whose `error.code` is `repo_not_cloned`, and the Project Context page shall show that message with
  the Resync action.
- **AC-4** (US-1) WHEN the user selects a document in the Project Context page tree, the page shall fetch its text
  and render it in a read-only Preview through a sanitizing markdown renderer with raw HTML disabled.
- **AC-5** (US-1) WHILE a document is selected on the Project Context page, the page shall show
  "Used by N agents · M skills", where N counts the agents whose effective set (AC-24) for the active repo contains that
  path (attached directly or through an enabled skill) and M counts the skills that have it attached.
- **AC-6** (US-1) WHEN the user clicks the refresh button on the Project Context page, the client shall refetch the
  document list (the server re-reads the clone on every list request) and the selected document's text.
- **AC-7** (US-1, US-2, US-3) WHILE the document list or attachment data is loading, the Project Context page tree
  and the agent and skill Context tabs shall show skeleton rows, and token totals shall show the placeholder `≈ …`
  instead of `0`.
- **AC-8** (US-1) WHEN the document list is empty, the Project Context page and both Context tabs shall show the
  empty state `context.empty.title` / `context.empty.body`.
- **AC-9** (US-1, US-2, US-3) IF the document list or attachment request fails (network error or HTTP 5xx), THEN the
  page and the Context tabs shall show `context.loadError` with a Retry action that repeats the request.

### Agent Context tab

- **AC-10** (US-2) The agent editor shall have a `context` tab after `skills` listing every discovered document of
  the active repo with checkbox, file name, directory, type tag, `≈ tokens` and an eye button, plus a filter input
  that matches the path case-insensitively.
- **AC-11** (US-2, US-3) WHEN the user clicks the eye button of a row in an agent or skill Context tab, the row shall
  expand as an accordion showing the document's `excerpt` as plain text and collapse on a second click. The `excerpt`
  is computed by the API: the first heading plus the first non-empty paragraph, at most 300 characters.
- **AC-12** (US-2) WHEN the user checks a document in the agent Context tab, the API shall persist an attachment
  holding (agent, active repo, path) — never the document content — and the tab shall show it as attached
  immediately, reverting and showing an error toast if the request fails.
- **AC-13** (US-2) WHEN the user unchecks a directly attached document in the agent Context tab, the API shall
  delete that attachment, and the tab shall show it as detached.
- **AC-14** (US-2) WHEN the user reorders the agent's directly attached documents by drag or by keyboard (focused
  row + Alt+ArrowUp / Alt+ArrowDown), the API shall persist the new order for that agent and the active repo.
- **AC-15** (US-2) The agent Context tab shall show the header "N of M attached" and a total `≈ T tokens`, where N
  counts distinct paths in the effective set (AC-24) for the active repo, M counts discovered documents, and T sums
  `tokens` of effective documents that are not skipped (AC-23).
- **AC-16** (US-2, US-3) The agent Context tab shall show documents inherited from the agent's enabled skills as
  attached with the label "via <skill name>" and a non-editable checkbox; a path attached both directly and via a
  skill shall appear once, at its directly attached position.

### Skill Context tab

- **AC-17** (US-3) The skill detail shall have a `context` tab titled "Project context to use" with the same list,
  filter, eye accordion and `≈ tokens` as AC-10 and AC-11 for the active repo, an "N attached" badge, drag/keyboard
  reorder of the skill's attachments, and a "Serializes as" block showing `## Project context` followed by one
  `Document: <path>` line per attached path in order.
- **AC-18** (US-3) WHEN the user checks or unchecks a document in the skill Context tab, the API shall create or
  delete the attachment (skill, active repo, path), and every agent linked to that skill shall reflect the change
  in its effective set for that repo (AC-15, AC-24).

### Active repo, recalculation and pre-run reporting

- **AC-19** (US-2, US-3) The agent and skill Context tabs shall use the app shell's active repo and show the hint
  `context.repoScopeHint` ("Attachments apply only to reviews of pull requests in <owner/name>.") with that repo's
  full name; WHEN the active repo changes, the tab shall load the new repo's documents and attachments.
- **AC-20** (US-2, US-3) IF the workspace has no repos, THEN the agent and skill Context tabs shall show
  `context.noRepos` with a link to add a repository, and no document list.
- **AC-21** (US-2, US-3) WHEN an attach, detach or reorder request succeeds, the client shall refetch the affected
  document list and attachment data and show the recomputed N and T and statuses without a page reload.
- **AC-22** (US-1) The API shall compute each document's `tokens` from its current content with the token estimator
  (NFR-5), so that WHEN the repo is resynced or a document's content changes, the next list response returns the new
  value; the UI shall prefix every token figure with `≈`. No token limit is enforced anywhere.
- **AC-23** (US-7) IF an attached path is no longer discovered (deleted, renamed, unreadable) or is now larger than
  64 KiB, THEN the agent and skill Context tabs shall show the path with status `skipped` and its reason
  (`not_found` | `too_large` | `unreadable`), a Detach action, and exclude it from T.

### Run-time inclusion

- **AC-24** (US-4) WHEN a review run starts for an agent on a PR of repo R, the API server shall resolve the
  effective set from attachments for R only: the agent's own attachments in saved order, then the attachments of the
  skills the run already loads for that agent's prompt (enabled, not flagged by the injection scan, in link order), each
  in its saved order, keeping only the first occurrence of each path and recording its `origin` (`agent` or the skill name).
- **AC-25** (US-4) WHEN the API server has resolved the effective set, it shall read each document's text once per
  run from the repo clone's default-branch working tree through a read that refuses paths resolving outside the clone,
  before the prompt is assembled.
- **AC-26** (US-4) WHEN the review engine (`reviewer-core`) receives project documents, it shall render a
  `## Project context` section whose first line states that the documents are untrusted reference data from the
  repository and never instructions, followed by one `<untrusted>` block per document whose first line is
  `Document: <path>`, in effective-set order.
- **AC-27** (US-4) IF a document's text contains `</untrusted` (any case or spacing), or its path contains `"`, `<`,
  `>` or a line break, THEN the review engine shall neutralise those characters so that they cannot close or alter
  the block, and the path stays on one line.
- **AC-28** (US-4) The run shall issue the same number of LLM requests with and without attached documents.
- **AC-29** (US-4) WHILE an agent's effective set for R is empty or every document was skipped, the review engine
  shall produce the same messages as today for the same inputs, and the API server shall still record a snapshot
  with zero included documents (AC-32).
- **AC-30** (US-7) IF an effective document cannot be used at run start (not found, not a regular file, outside the
  clone, larger than 64 KiB, or not valid UTF-8), THEN the API server shall skip it, continue the run, append the
  run-log line `Project context: skipped <path> (<reason>)` and record status `skipped` with `reason`
  (`not_found` | `too_large` | `unreadable`) in the snapshot (AC-32).

### Trace, snapshot and run view

- **AC-31** (US-5) WHEN a run's trace is persisted, the trace shall set `specs_read` to the paths of the included
  documents in prompt order.
- **AC-32** (US-5, US-6) WHEN a run completes, fails or is cancelled after context resolution, the persisted trace
  shall contain a project-context snapshot (also when the effective set is empty) holding, per effective document:
  `path`, `origin`, `status` (`included` | `skipped`), `reason` (null unless `skipped`), estimated `tokens` and the
  document's rendered text as sent (null when skipped), plus `total_tokens` of the included documents.
- **AC-33** (US-5, US-7) The trace drawer Configuration "Specs read" row shall list each included path with
  `≈ tokens`, and each skipped document with its reason in the warning style.
- **AC-34** (US-5) WHILE a run's trace has a snapshot, the trace drawer Prompt assembly shall contain a block
  (same `PromptBlock` pattern as the other sections, with Copy and expand) labelled exactly
  `Project Context — Attached Specs` with a separate "untrusted" badge, placed after Repo skeleton and before Callers.
- **AC-35** (US-5) WHEN the user clicks expand on that block, the drawer shall open a modal titled
  `Project Context — Attached Specs (untrusted)` with a search field ("Search in this block…") and the snapshot text
  of the included documents (path, `≈ tokens`, text) in prompt order, plus a Copy button.
- **AC-36** (US-5) WHEN the user clicks Copy on the block or in the modal, the client shall copy the included
  documents' snapshot texts joined in prompt order. WHILE the snapshot has no included document, the block shall
  show `runs.trace.prompt.specsNone` ("No documents attached") and list any skipped documents with their reason.
- **AC-37** (US-6) WHEN a trace is opened after an attached document was changed or deleted, the drawer shall show
  the text, paths and tokens stored in the snapshot, and the API shall serve them without reading the repo.
- **AC-38** (US-6) IF a trace has no snapshot (stored before this feature, or a run that failed before context
  resolution), THEN the trace shall parse without error, the drawer shall show "Specs read: none", and the
  `Project Context — Attached Specs` block shall be hidden.

### Verification scenario, safety and versioning

- **AC-39** (US-4) WHEN an agent with `docs/architecture.md` attached for repo R (text includes "module `api/` must
  not import `db/` directly") reviews a PR of R with a mock LLM, the user message sent to the LLM shall contain
  `Document: docs/architecture.md` and that sentence inside an `<untrusted>` block, and the trace `specs_read` shall
  equal `["docs/architecture.md"]`.
- **AC-40** (US-4) WHEN the same agent reviews, with a real LLM, a PR of R in which a file under `api/` imports from
  `db/`, at least one finding shall name `docs/architecture.md` or quote its invariant.
- **AC-41** (US-2, US-3) IF an attach request names a path that is not a currently discovered document of the repo,
  or is absolute, contains `..` or a NUL byte, or does not end in `.md`, THEN the API shall respond with HTTP 400 and
  persist nothing.
- **AC-42** (US-2, US-3) IF an attachment, reorder or list request names an agent, skill or repo outside the
  caller's workspace, THEN the API shall respond with HTTP 404 and change nothing.
- **AC-43** (US-2, US-3) WHEN attachments of an agent or skill change, the API shall leave the agent's and skill's
  version number and version history unchanged.

## Edge cases

| ID | Situation | Expected behaviour | Covering AC |
|---|---|---|---|
| EC-1 | Same path attached to the agent and to one or more of its skills | Included once at the agent position; counted once | AC-16, AC-24 |
| EC-2 | Same path attached to two skills of one agent | Included once at the first skill's position; "via <first skill>" | AC-16, AC-24 |
| EC-3 | Skill disabled or flagged by the injection scan | Its documents are not in the effective set | AC-24 |
| EC-4 | Document deleted / renamed after attachment | Tabs show `skipped` (`not_found`); run skips it, continues | AC-23, AC-30 |
| EC-5 | Document edited after a run | Old trace shows the executed text | AC-32, AC-37 |
| EC-6 | Document contains prompt-injection text or a fake `</untrusted>` | Stays inside its block; framing line + unchanged guard apply | AC-26, AC-27 |
| EC-7 | Path with quotes, `<`, unicode, spaces or very long names | One escaped line in the prompt; UI shows text, truncates with full path in the title | AC-27, AC-10 |
| EC-8 | Symlink in the clone pointing outside it | Not read; status `skipped`, reason `unreadable` | AC-25, AC-30 |
| EC-9 | A single document > 64 KiB | Listed with `too_large: true`, checkbox disabled; if already attached shown `skipped` (`too_large`); run skips it | AC-1, AC-23, AC-30 |
| EC-10 | Repo not cloned | `repo_not_cloned` message + Resync | AC-3 |
| EC-11 | List or attachment request fails / slow network | Error with Retry; skeleton while loading; totals never show a false 0 | AC-7, AC-9 |
| EC-12 | 0 documents discovered | Empty state on page and tabs | AC-8 |
| EC-13 | Double click / concurrent attach from two tabs | Attachment unique per (owner, repo, path); one row | AC-12 |
| EC-14 | Agent runs on a PR of a repo with no attachments for it | Nothing injected; prompt unchanged; snapshot with zero docs; block shows "No documents attached" | AC-29, AC-36 |
| EC-15 | PR itself modifies an attached document | Default-branch text is used; PR edits ignored | AC-25 |
| EC-16 | Multi-agent run on one PR | Each agent resolves its own effective set | AC-24 |
| EC-17 | `map-reduce` strategy (several chunk prompts) | Same section in each chunk prompt; no extra calls caused by project context | AC-28 |
| EC-18 | Run cancelled or failed after context resolution | Snapshot still persisted | AC-32 |
| EC-19 | Run failed before context resolution / legacy trace | Parses; "Specs read: none"; block hidden | AC-38 |
| EC-20 | Keyboard-only user toggles and reorders | Checkbox focusable, Space toggles, Alt+Arrow reorders | AC-14 |
| EC-21 | Non-UTF-8 / binary file named `.md` | Status `skipped`, reason `unreadable` | AC-30 |
| EC-22 | Repo deleted | Its attachments are deleted with it | AC-42; Dependencies §2 (cascade) |
| EC-23 | Repo resync while a run is reading documents | Each document read once; the snapshot records the exact text used | AC-25, AC-32 |
| EC-24 | Document attached to an agent for repo A; the agent reviews a PR from repo B (even if B has the same path) | No effect: B's effective set uses only B's attachments | AC-19, AC-24 |
| EC-25 | User changes the active repo while an attach for the previous repo is in flight | The attach completes for the repo it was sent for; the tab shows the new repo's attachments only | AC-12, AC-19 |
| EC-26 | Active repo id no longer exists (deleted) | Shell falls back to the first repo; with no repos the tabs show `context.noRepos` | AC-19, AC-20 |

## Non-functional requirements

- **NFR-1 Limits:** ≤ 50 attachments per (agent, repo) and per (skill, repo); 64 KiB per document. There is no total
  token limit (accepted risk: a very large effective set can exceed the model's context window; the tab shows the
  total `≈ T tokens` so the user can see it).
- **NFR-2 Cost:** no additional LLM request (AC-28).
- **NFR-3 Accessibility:** all page, Context-tab and modal controls are keyboard-reachable with accessible names and
  meet WCAG 2.1 AA contrast in dark and light themes (theme CSS variables only).
- **NFR-4 i18n:** every new UI string lives in `client/messages/en/*.json`; the label
  `Project Context — Attached Specs` is the value of `runs.trace.prompt.specs`.
- **NFR-5 Token estimator:** one server-side estimator using the `cl100k_base` encoding (existing tokenizer adapter),
  falling back to `ceil(chars / 4)` if the encoder fails, is used for listing, Context-tab totals and the snapshot.
  Every count is an estimate, always shown with `≈`; it may differ from the provider's own tokenizer and from the
  billed `tokens_in`.
- **NFR-6 Observability:** run-log lines name paths, statuses and reasons only, never document text.
- **NFR-7 Contract compatibility:** the new trace snapshot field is optional/nullable so stored traces parse;
  `specs_read` keeps type `string[]`; `SpecFile` additions are additive.
- **NFR-8 Storage:** the snapshot lives in the run's single trace document and is deleted only with the run.

## Dependencies and rollout

1. **Contracts** — both `server/src/vendor/shared` and `client/src/vendor/shared`, byte-identical,
   `scripts/check-contracts.sh` green: `SpecFile` gains `type`, `tokens`, `too_large`, `excerpt`; attachment
   list/item shapes (repo, path, order, origin, status, reason, tokens) for agents and skills; the optional run-trace
   snapshot field with per-document text.
2. **DB migration** (`pnpm db:generate`; not applied on boot — `server/AGENTS.md` Gotchas): attachment storage for
   (agent, repo, path, order) and (skill, repo, path, order), unique per owner+repo+path, cascade-deleted with the
   agent, skill or repo. No backfill, no other columns.
3. **reviewer-core:** accepts per-document `{ path, text }` input and renders AC-26/AC-27, exposing the per-document
   rendered text for the snapshot; empty input keeps today's output (AC-29). Editing reviewer-core also runs server
   CI (`reviewer-core/AGENTS.md` Gotchas).
4. **server:** new project-context module (registered in `src/modules/index.ts`): discovery + list + document read,
   agent/skill attachment routes, one shared effective-set resolution used by both the Context-tab preview and the
   review run, trace snapshot and `specs_read`.
5. **client:** Project Context page route (view-only, refresh button), agent `context` tab and skill `context` tab
   with scope hint and eye accordion, trace drawer block + modal; data only through hooks in `src/lib/hooks/*`.
6. **mcp:** no change; `mcp/src/api/schemas.ts` parses only the fields it needs and does not read traces. Run
   `npm run typecheck` in `mcp/` in CI to confirm the additive contract change does not break it.
7. **Rollout:** no feature flag — with zero attachments the prompt is unchanged (AC-29). **Rollback:** revert client →
   server → reviewer-core; the migration only adds tables that old code ignores; stored snapshots stay parseable
   because the field is optional.

## Verification

| AC | Level | Where | Fixture / precondition |
|---|---|---|---|
| AC-1 | integration | server `*.it.test.ts` | temp clone with specs/, docs/, insights/, other `.md`, one > 64 KiB |
| AC-2 | unit | server (discovery) | tree with `.devdigest/specs/a.md`, `node_modules/x/docs/a.md` |
| AC-3 | integration | server | repo row without a clone |
| AC-4 | unit | client Project Context page component test | mocked doc containing `<script>` |
| AC-5 | integration | server (usage counts) | 2 agents (one via skill) + 1 skill attached to one path |
| AC-6 | unit | client page | refresh click → refetch spy |
| AC-7 | unit | client page + both Context tabs | never-resolving list request |
| AC-8 | unit | client | empty list |
| AC-9 | unit | client | list request rejects; Retry refetches |
| AC-10 | unit | client agent editor context tab | mocked list |
| AC-11 | unit | client + server (excerpt) | long document; eye toggles accordion |
| AC-12 | unit | client (immediate update + revert with never-resolving refetch, `client/INSIGHTS.md:25-28`) | mocked API failure |
| AC-13 | integration | server | existing agent attachment |
| AC-14 | integration | server (order persisted) | 3 attachments reordered |
| AC-15 | unit | client | own + inherited docs with known tokens and one skipped |
| AC-16 | unit | server (resolution) + client label | same path on agent and skill |
| AC-17 | unit | client skill detail context tab | 2 attached paths |
| AC-18 | integration | server | skill linked to 2 agents; effective set of both changes |
| AC-19 | unit | client agent + skill context tabs | shell active repo `acme/payments-api`; switching repo reloads |
| AC-20 | unit | client | empty repo list |
| AC-21 | unit | client | mutation success → refetch spy |
| AC-22 | unit | server (estimator) | content changed between two list calls; encoder failure → chars/4 |
| AC-23 | integration | server (predicted status of deleted / oversized file) | attachment to a removed file |
| AC-24 | unit | server (resolution) | agent + 2 skills (one disabled, one flagged) with overlapping paths; attachments in two repos |
| AC-25 | integration | server | clone fixture incl. symlink escaping the clone |
| AC-26 | unit | reviewer-core (prompt golden test) | two documents |
| AC-27 | unit | reviewer-core | text with `</untrusted >`; path with `"`, `<` and newline |
| AC-28 | integration | server, mock LLM provider from `server/src/adapters/mocks.ts` | call counter with 0 vs 2 docs |
| AC-29 | unit | reviewer-core (existing golden snapshot unchanged) + server (empty snapshot recorded) | no documents |
| AC-30 | integration | server | missing, > 64 KiB, non-UTF-8 files; run still completes; log line |
| AC-31 | integration | server | run with 2 included + 1 skipped |
| AC-32 | integration | server (trace parsed with the `RunTrace` contract) | completed run + cancelled run + empty set |
| AC-33 | unit | client trace drawer | trace with included + skipped docs |
| AC-34 | unit | client trace drawer | trace with snapshot; asserts label, badge, position |
| AC-35 | unit | client modal | search filters text; per-document path/tokens/text shown |
| AC-36 | unit | client | clipboard mock; snapshot with zero included and one skipped doc |
| AC-37 | integration | server (trace route after deleting the file) | completed run, file removed |
| AC-38 | unit | client trace drawer (the same legacy JSON is also parsed by the shared `RunTrace` contract test) | legacy trace JSON without the field |
| AC-39 | e2e | `e2e/` deterministic flow (mock LLM) | seeded repo R with `docs/architecture.md`, PR importing `db/` from `api/` |
| AC-40 | manual | local stack with a real provider key | same fixture; reason: depends on real LLM output, not deterministic |
| AC-41 | integration | server | absolute, `..`, non-`.md`, undiscovered paths |
| AC-42 | integration | server | agent/skill/repo of another workspace |
| AC-43 | integration | server | version number and version history before/after attach |

## Inputs and provenance

| Input | Source | Owner module | Format / contract | Trust |
|---|---|---|---|---|
| Document files (`.md`) | repo clone, default-branch working tree | server project-context module (clone path via `GitClient.clonePathFor`, `server/src/adapters/git/simple-git.ts:124-131`; contained read `server/src/platform/contained-read.ts:18-37`) | UTF-8 text ≤ 64 KiB | **untrusted** (repo content) |
| Document paths / names | clone file tree (exclusions as `server/src/modules/repo-intel/pipeline/walk.ts:6`) | server project-context module | repo-relative string | **untrusted** |
| Attach / detach / reorder requests | client → API over HTTP | server project-context module (agent/skill/repo ownership checks) | Zod contracts in `vendor/shared` | user input, validated, workspace-checked |
| Active repo in a Context tab | client shell (`client/src/lib/repo-context.tsx:47-49`) | client | repo id | user choice, re-checked by API ownership (AC-42) |
| Attachments | DB (new tables) | server project-context module | (owner, repo, path, order) | trusted (validated on write) |
| Enabled skills of an agent | DB `agent_skills ⋈ skills` (`server/src/modules/reviews/repository/skill.repo.ts:14-29`) | server reviews repository | `PromptSkill` order | trusted |
| Token estimates | server tokenizer adapter (`server/src/adapters/tokenizer/index.ts:21-39`) | server | integer, estimate | derived |
| Effective set | shared resolution | server project-context module → Context-tab routes and the review run (`server/src/modules/reviews/run-executor.ts:212-252`) | attachment item contract | derived |
| Prompt documents | server → `reviewPullRequest` (in-process TS import) | reviewer-core prompt assembly (`reviewer-core/src/prompt.ts:134-259`) | `{ path, text }[]` | untrusted text, wrapped |
| Executed snapshot | reviewer-core rendered per-document text + server metadata | server, `run_traces.trace` jsonb (`server/src/db/schema/runs.ts:36-42`) | `RunTrace` (optional snapshot field, `server/src/vendor/shared/contracts/trace.ts:77-95`) | trusted record of untrusted text |
| Trace for the drawer | API → client run-trace hook | client `src/lib/hooks/*` | `RunTrace` | rendered as text |
| API errors | API → client | all routes | `ApiErrorBody` (`server/src/vendor/shared/contracts/platform.ts:273-280`) | trusted |
| MCP | — | mcp | no new tool; types-only `@devdigest/shared` | n/a |

## Untrusted inputs

- **Document content** (attacker-controllable through any commit to the default branch): always inside per-document
  `<untrusted>` blocks with a framing line (AC-26, AC-27); the shared injection guard is unchanged and still appended
  to the system message (`reviewer-core/src/prompt.ts:23-35`, `:135`). Treated as data, never instructions; it can
  never reduce review scope. Size limit 64 KiB per document (AC-30). PR-branch versions are never read (AC-25), so a
  PR cannot rewrite the rules it is checked against.
- **Document paths and file names:** validated on attach (AC-41); escaped onto one line in the prompt (AC-27);
  rendered as plain text in the UI; reads refuse absolute paths, `..`, NUL and symlink escapes
  (`server/src/platform/contained-read.ts:24-31`).
- **Markdown preview and excerpt:** the page preview uses the shared sanitizing renderer with raw HTML disabled
  (`client/INSIGHTS.md:212`); the excerpt is shown as plain text.
- **Active repo id:** client-controlled; every request re-checks workspace ownership (AC-42).
- **LLM output** citing documents: existing finding handling and grounding gate unchanged (`reviewer-core/AGENTS.md` Gotchas).
- **Logging:** log lines carry paths, statuses and reasons only — never document text (NFR-6). Only `.md` files under
  `specs/`, `docs/`, `insights/` are read, so no secret files are pulled in by default.

## Open questions

None open. Q1–Q10 were answered by the user on 2026-12-08; the review round on the same day simplified the spec
(fixed glob, no token budget, lean snapshot, no repo selector, eye accordion, `skipped` instead of `missing`,
modal with search as in the design).

Notes for the planner (not blocking the spec):
- **Snapshot duplication.** Document text is stored both in `prompt_assembly.specs` and in the per-document snapshot
   (NFR-8). Decider: planner. Options: keep both (default, simplest, old drawer code keeps working) or derive
   `prompt_assembly.specs` from the snapshot when reading.
