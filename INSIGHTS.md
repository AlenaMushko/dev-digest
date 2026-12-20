# Insights

Cross-package and process lessons (planning, research, AI agents and tools, token/context cost, review habits). Package-specific lessons live in `<package>/INSIGHTS.md`. Traps, non-obvious behaviour, approaches that
failed and why. Read the relevant section on demand, never whole. Maintained by the
`engineering-insights` skill (`.claude/skills/engineering-insights/SKILL.md`).
Append-only: newest at the bottom of each section. Corrections go in as
`> **Superseded YYYY-MM-DD:** …`, never as deletions.

Entry format (Session Notes and Open Questions are `- YYYY-MM-DD — …` one-liners):

```
### YYYY-MM-DD — short imperative title
**Insight:** symptom + root cause — what is non-obvious
**Rule:** ALWAYS/NEVER <action> — because <reason>
**Evidence:** path/to/file.ts → symbolName() | test name | command
```

Only add an entry if it is non-obvious from reading the code, specific, and
actionable cold.

---

## What Works

### 2026-12-04 — Reuse existing findings for small corrections
**Insight:** Context: updating existing research or code. Mistake to avoid: repeating full research, reviews or tests for a small correction, which wastes tokens.
**Rule:** ALWAYS reuse existing findings and validate only the affected areas unless a broader check is justified — because re-running everything costs tokens and time without new information.
**Evidence:** user correction during MCP work (2026-12-04)

### 2026-12-07 — Replace a gate agent with a deterministic script and reuse runner evidence by state id
**Insight:** a pre-implementation plan-verifier agent re-read the same files and re-ran checks the runner already had; the same checks were also repeated by reviewers and pr-self-review.
**Rule:** ALWAYS prefer a script (`plan_lint.py`, `evidence.py`) over an LLM agent for checkable gates and reuse PASS/FAIL results only for the same state id and command, because it cuts duplicate runs and tokens without weakening fail-closed behaviour (BLOCK/SKIPPED are never reused).
**Evidence:** `scripts/agent/plan_lint.py`; `scripts/agent/evidence.py` → `reusable_check()`

### 2026-12-07 — Store spec/plan approval evidence before the final gate or plan-verifier returns UNVERIFIED
**Insight:** plan-verifier has no shell and reads `<run>/checks/approval.txt`; the /sdd skill did not write it, so G.approval came back UNVERIFIED although both approvals were intact. Writing the `specs.py verify` output of SPEC and PLAN plus the final state id there, then asking plan-verifier to re-check only that item, closed it in one cheap round.
**Rule:** ALWAYS store `specs.py verify` output for SPEC and PLAN in `checks/approval.txt` right before launching the two final reviewers, because without it G.approval can never be PASS.
**Evidence:** `.claude/agents/plan-verifier.md` → "G.approval evidence"; `.claude/skills/sdd/SKILL.md` → phase 6

### 2026-12-08 — Move sealed specs by re-keying approval records, never by re-approving
**Insight:** Context: renaming the SDD layout from `F###-slug/spec/SPEC.md` to `<slug>/spec.md`. Approvals are keyed by repo-relative path with a sha256, so a plain `git mv` breaks `verify`, and editing headers (`Spec ID: F002`) would break the hash. Case-insensitive macOS also makes `is_file()` treat `SPEC.md` as `spec.md`, so layout checks need an exact-name listing.
**Rule:** ALWAYS move sealed documents byte-for-byte and re-key their records with `python3 scripts/agent/specs.py migrate-records --map OLD=NEW` (all-or-nothing, refuses on any sha256 mismatch), and map the sealed header ids through `LEGACY_IDS` in `specs.py` — because re-approving or editing a sealed file destroys the integrity proof; never use `is_file()` alone to tell `spec.md` from `SPEC.md`.
**Evidence:** `scripts/agent/specs.py` → `migrate_records()`, `_exact_file()`, `LEGACY_IDS`; test `test_migrate_records_requires_unchanged_bytes_and_is_all_or_nothing`

## What Doesn't Work

### 2026-12-04 — Verify research claims against primary sources
**Insight:** Context: technical research and best practices. Mistake: relying on secondary summaries without reading the official documentation.
**Rule:** ALWAYS verify key claims against primary sources (official docs, changelogs, source) and explicitly mark anything unverified — because secondary summaries are often stale or wrong.
**Evidence:** user correction during MCP research (2026-12-04); `researcher` agent report "not found" list

### 2026-12-04 — Qualify token and performance estimates
**Insight:** Context: token usage and performance analysis. Mistake: presenting approximate token costs as universal measurements.
**Rule:** ALWAYS measure actual usage, or state the estimate's assumptions and limits — because token cost varies by tokenizer, model and content.
**Evidence:** user correction during MCP token-cost discussion (2026-12-04)

### 2026-12-04 — Get approval on research before planning implementation
**Insight:** Context: architecture and technology evaluation. Mistake: moving to implementation planning before the recommendations were approved.
**Rule:** ALWAYS present recommendations, trade-offs and sources first and wait for approval before planning — because the plan builds on a decision the user has not yet made.
**Evidence:** user correction during MCP evaluation (2026-12-04); see also memory `staged-work-approval`

### 2026-12-04 — Confirm an ambiguous write by a new resource id, not old results
**Insight:** After a timed-out review start the PR may already hold an older finished review or run for the same agent. Treating it as confirmation hides a lost or duplicated paid run.
**Rule:** ALWAYS snapshot the ids of existing runs for the same PR and agent before a paid write, and after an ambiguous failure accept only a run id absent from the snapshot — because an old finished result looks identical to a fresh one.
**Evidence:** `server/src/modules/reviews/service.ts` → `runReview()` (creates runs and returns run ids)

### 2026-12-04 — [REVIEW NEEDED] Budgeted pagination must always advance
**Insight:** When a page is cut by an output budget and one item alone exceeds it, dropping what does not fit returns zero items with the same next_offset, so a client loops forever.
**Rule:** ALWAYS return at least one field-capped item per page with a strictly increasing next_offset, and test a single oversize item — because otherwise paging never terminates.
**Evidence:** user requirement during MCP design (2026-12-04); test planned in `mcp/test/findings-view.test.ts`, not yet implemented

### 2026-12-04 — Never point an error at an automatic paid re-run
**Insight:** Error texts like "call run_agent_on_pr again" make agents retry a token-spending write on their own.
**Rule:** NEVER put an unconditional re-run of a paid tool in an error's next step; tell the agent to check state with a read tool and ask the user first — because agents follow "Next:" hints literally.
**Evidence:** user requirement during MCP design (2026-12-04)

### 2026-12-04 — Plan once, deadline once: pass one absolute deadline through every phase
**Insight:** A fix that bounds one phase (poll loop) while another phase (start recovery) keeps its own fixed sleeps passes review and tests until someone checks total wall time.
**Rule:** ALWAYS define the time budget of a tool call as one absolute deadline at the top and thread it into every phase — because per-phase timers add up and the verifier only sees the sum when a test asserts it.
**Evidence:** `mcp/src/core/launch.ts`, `mcp/src/tools/run-agent.ts` → `deadlineAt`

### 2026-12-07 — Do not let agent docs duplicate the agent files
**Insight:** `.claude/agents/README.md` repeated every agent's contract and drifted from the agent files (doc-writer still listed `specs/<feature>/{SPEC,PLAN}.md` as writable after the hook denied it).
**Rule:** NEVER restate an agent's contract outside its own file; keep README as an index and CONTEXT.md as the single gate table, because duplicates silently contradict the hook-enforced behaviour.
**Evidence:** `.claude/agents/doc-writer.md` (Files table); `.claude/agents/CONTEXT.md` §8

### 2026-12-07 — Guard probes must use a uniquely matching old_string and a decoy store
**Insight:** an Edit probe whose old_string matches several times is rejected by the tool before the PreToolUse hook runs, so the probe proves nothing; probes against the real approvals.json were refused by the auto-mode classifier.
**Rule:** ALWAYS probe a protected file with a unique old_string and aim destructive probes at a decoy under `~/.claude/plans/zz-*`, because only then is a deny attributable to the guard and safe.
**Evidence:** `scripts/agent/validation/SCENARIOS.md`; `scripts/agent/validation/check_guard_log.py`

### 2026-12-07 — Never assert the Wave 0 stub body in plan acceptance
**Insight:** a task acceptance such as `grep NOT_IMPLEMENTED expect =1` is true only until the implementing task replaces the stub, so the final acceptance run reported a FAIL that was a plan-design defect.
**Rule:** NEVER assert stub-state text in typed acceptance; use `file: ... exists` plus typecheck, because the RED check proves the stub and `plan_lint.py` now rejects the pattern.
**Evidence:** `scripts/agent/plan_lint.py` → stub grep check; test `test_stub_state_grep_is_rejected_but_expect_zero_is_fine`

### 2026-12-07 — Never trust an agent's report about invisible characters; read the file
**Insight:** The test-writer reported that the AC-7 NBSP was written as the escape ` `, but the locked file held a literal U+00A0 (renders as a plain space, so a formatter could silently turn it into U+0020). The report and the file disagreed and the red_check passed either way.
**Rule:** ALWAYS check a task that depends on special characters with a unicode-aware read of the file (`python3 -I -c "…count(chr(0xa0))"`, and match escapes case-insensitively: it was ` `) before locking, because agent summaries and terminal rendering both hide the difference.
**Evidence:** `reviewer-core/test/slugify.test.ts` → test "AC-7 treats U+00A0 (NBSP) as whitespace"; `scripts/agent/lock_tests.py lock --relock --by-user`

### 2026-12-08 — Approve a spec only through specs.py, never by editing Status
**Insight:** Context: approving a SPEC in the SDD flow. Mistake: switching `Status: draft` to `approved` with `sed`, which writes no sha256 record, so `specs.py verify` fails and the plan stage cannot start. `specs.py approve` also refuses a numbered line (`1.`) under `## Open questions` (specs.py:172-174), even when the text says none are open.
**Rule:** ALWAYS run `python3 scripts/agent/specs.py approve <SPEC> --by-user` after the user approves, and keep planner notes in `## Open questions` as `-` bullets — because only the script records the hash that `verify`, the hooks and `/run-plan` check.
**Evidence:** `scripts/agent/specs.py:171-177`; F002 approval run (2026-12-08), `verify` exit 0 after the fix

### 2026-12-08 — Locked acceptance tests must be checked against the intended implementation and the real environment
**Insight:** F002 needed three user-approved relocks: EC-6 counted `## Diff to review` headings inside an untrusted doc block, EC-23 forbade the wrapper's own `</untrusted>` in text it also required to be the wrapped block, and AC-29 compared full prompts that contain a derived-intent block produced by a real provider via keys in `server/.env`. Two locked client tests also carried `as any` that fails `pnpm lint` and only surfaced at the final gate. red_check was green for all of them because it only proves "fails for the right reason".
**Rule:** ALWAYS have test-writer dry-run each acceptance assertion against the planned implementation (and `pnpm lint` on the new test files) before locking — because a locked test that is unsatisfiable, environment-dependent or lint-failing costs a hard stop and a relock later.
**Evidence:** run `20261208-174515-8c3c` (F002); `lock_tests.py lock --relock --by-user`; `reviewer-core/test/prompt-project-context.test.ts` → "AC-26 EC-6"

### 2026-12-09 — Sub-feature spec: bare "parent AC-n" breaks plan_lint, and the write guard is bound per run
**Insight:** a sub-feature spec that cites parent ids as "parent AC-36" makes `plan_lint` read them as the sub-spec's own ids ("not in Verification table", "covered by no task"); only the `<slug>/AC-n` form counts as foreign. Separately, `spec-creator` was blocked because the run's write guard was still bound to the parent dir — `run.py new --feature-dir` had not been run for the sub-feature.
**Rule:** ALWAYS cite parent requirements as `<parent-slug>/AC-n` in sub-feature spec and plan, and ALWAYS run `run.py new --feature <slug> --feature-dir <sub-dir>` before spawning spec-creator/implementation-planner — because fixing either after approval forces a spec re-approval.
**Evidence:** `scripts/agent/plan_lint.py` `norm_ids`; `specs/onboarding-generator/system-diagram/spec.md` (18 citations rewritten, re-approved)

### 2026-12-09 — Locked tests written without a GREEN dry-run can contain defects
**Insight:** Of 8 client RED tests locked for pr-risk-brief, 3 had defects in the test itself (ambiguous `document.querySelector` across two files with equal patches; a "no nav text" helper contradicting a required Back button; `mockFetch` object route ignoring status). Implementers correctly refused to edit them, costing a relock round each.
**Rule:** Before locking RED tests, have each assertion reviewed against a reference/fake implementation or scope queries to one container and use function-form `mockFetch` routes — because a relock needs `--by-user` and a `--relock` replaces the whole manifest (server seal was lost once).
**Evidence:** commits 99be1db, 6b5399c (pr-risk-brief); `lock_tests.py lock --relock` replaced the manifest

### 2026-12-12 — Skill evals: classify a failure before changing a practice or the skill
**Insight:** Context: a skill case scores worse with the skill than without (evals/, unit-testing). Mistake: I loosened the token-expiry practice from "1 ms earlier" to "1 ms or 1 s" because the skill's example uses 1 s. The rerun showed all 5 with-skill passes use 1 s, so the gain came from the looser grader, and a 1 s step misses a seconds-truncation bug on a ms-precision `Date`. I also turned one fixture's contract ("rejection propagates unchanged", digest AC-3) into a general SKILL.md §1 rule, which contradicts intent AC-3 (wrap in `LlmUnavailableError` with `cause`). I then graded the orchestrator, which has no spec, against that rule.
**Rule:** ALWAYS label each failing practice as a skill defect (fix the skill), a grading defect (the practice demands what no contract states: fix the practice) or a model limitation (change nothing). Never loosen a practice to match a skill example, and require in a practice only what the fixture's spec or contract states — because otherwise the pass rate rises while the skill and the grader both get worse.
**Evidence:** evals/results/benchmarks/2026-12-12T13-25-47-515Z (expiry 5/5 vs 5/5, every candidate "just before" = 09:59:59); fixtures/intent.spec.md AC-3 vs digest.spec.md AC-3; fixtures/pr-review.ts has no spec
> **Update 2026-12-12:** a fourth label, the check demands text the prompt does not ask for: discount-fix required the test file in the reply although the prompt asks only for changed files, so every correct baseline (discount.ts only) failed (0/3). Grade only what the prompt asks the reply to contain.

### 2026-12-18 — Planner that only reads loses everything at its turn cap
**Insight:** implementation-planner (40 turns) spent all turns on Read/Grep for a 112-AC spec, hit the cap with 0 edits and no `plan.md`; the work was lost and the agent had to be resumed.
**Rule:** ALWAYS tell a single-file-writing agent to write a draft of its output file by ~60% of its turn budget and refine it with Edit, and put a code map from the spec in its prompt — because a capped agent returns nothing if the file does not exist yet.
**Evidence:** `specs/export-to-ci/` held only `spec.md` after planner run a4607cb860e6175b7 (40/40 turns, 0 edits)

### 2026-12-18 — Fetch-tool summaries of long docs pages are not evidence
**Insight:** a web-fetch pass over docs.github.com returned model-extracted summaries for pages over ~40k characters (continue-on-error, fine-grained permissions); one first pass even claimed a section was missing that the verbatim text contained, and subagents warned the quote-length cap conflicts with verbatim requests.
**Rule:** ALWAYS mark each PV fact as verbatim or summary-only, and confirm high-risk facts (commit SHAs, advisories) from a machine source such as `git ls-remote` or the GitHub advisories API — because a summary can omit or invent a clause.
**Evidence:** `git ls-remote --tags https://github.com/actions/checkout.git refs/tags/v7.0.1`; `/Users/olena/.claude/plans/export-to-ci/runs/20261218-185740-d7df/artifacts/main/pv-report.md`

### 2026-12-18 — Never reset an approved spec to draft to amend it; supersede it
**Insight:** `specs.py approve` needs `Status: draft`, so flipping an approved spec/plan back to draft and re-approving "works" mechanically, but it overwrites the original `approvals.json` record that no supported command can restore (`approve` refuses non-draft, `migrate-records` only re-keys).
**Rule:** ALWAYS put changes to an approved spec/plan into a new dir allocated by `specs.py next` with `Supersedes: <old-slug>`, copy the content with only the header changed, and approve it normally — because README rule 5 forbids in-place change and the original approval hash is unrecoverable once overwritten.
**Evidence:** `specs/export-to-ci-r2/` (Supersedes: export-to-ci); `scripts/agent/specs.py` → `approve()`, `verify()`

### 2026-12-19 — A locked RED test can hide a fixture bug that no correct implementation passes
**Insight:** RED proves a test fails, not that it can pass. In `AgentPicker.test.tsx` the default POST stub wraps the body twice (`{body:{id}}`), so the navigation URL can never contain the run id; and the AC-106 cleanup test fails on a describe title in the locked picker test that names the removed component.
**Rule:** ALWAYS dry-run each locked test against a minimal correct implementation before locking it (or have `red_check` also prove one GREEN path) — because a wrong fixture is only found at the end and needs the user's approval to fix.
**Evidence:** `client/src/app/repos/[repoId]/pulls/[number]/_components/AgentPicker/AgentPicker.test.tsx` → `setup()`, describe "AgentPicker smoke"; `client/src/test/multi-agent-cleanup.test.ts` "AC-106"

## Codebase Patterns

### 2026-12-04 — Derive MCP tool annotations from the real call graph
**Insight:** A route that looks like a read, GET /repos/:id/pulls, syncs from GitHub and upserts into the DB, so a tool built on it is neither readOnly nor closed-world.
**Rule:** ALWAYS set readOnlyHint/openWorldHint from what every API call in the handler really does, and keep idempotentHint only after confirming the state converges — because route names hide side effects and clients base permission prompts on the hints.
**Evidence:** `server/src/modules/pulls/service.ts` → `PullsService.list()`, `backfillDiffStats()`; `server/src/modules/pulls/repository.ts` → `upsertFromList()`

### 2026-12-04 — Read tools return failed or cancelled runs as data, not errors
**Insight:** A read tool that reports a run which ended failed or cancelled has succeeded at reading. Marking it isError makes agents treat the lookup as broken and retry, while the write tool that waited for the run fails its own goal and keeps isError.
**Rule:** ALWAYS return an observed failed/cancelled run from a read tool as OK data with status and cause, and reserve isError for the tool itself failing — because isError triggers retry behaviour in agents.
**Evidence:** user decision during MCP tool design (2026-12-04)

### 2026-12-05 — Do not change a contract's semantics only to silence a non-critical tooling warning
**Insight:** Inspector portability warnings suggested (and I recommended) replacing `null` with absent/`.optional()` fields, which would change the contract (explicit null vs missing). The user chose to keep `null` and fix only the schema spelling (`anyOf`); this worked without touching handlers, required fields or responses.
**Rule:** ALWAYS first look for a change that alters only how the contract is expressed (schema spelling, helper) and keeps explicit nulls, required fields and values — because a lint warning is not worth a client-visible semantic change; NEVER move to optional/absent without explicit approval. If the converter cannot produce the spelling, stop and propose an alternative instead of changing semantics.
**Evidence:** `mcp/src/core/schemas.ts` → `nullableAnyOf` | `mcp/test/output-schema-portability.test.ts`

### 2026-12-09 — Commit only your hunks of files that hold another feature's uncommitted changes
**Insight:** shared files (`modules/index.ts`, `_journal.json`, `keys.ts`, `nav.ts`, `meta.json`) were dirty from another feature, so `git add` would have committed foreign work.
**Rule:** ALWAYS build the blob from `git show HEAD:<file>` plus only your own lines, write it with `git hash-object -w --stdin`, stage it with `git update-index --cacheinfo`, then commit — because the working tree keeps the other feature's changes untouched.
**Evidence:** onboarding-generator commits `c16319c` (journal), `979ec22` (`modules/index.ts`), `3e0a091` (`nav.ts`)

## Tool & Library Notes

### 2026-12-07 — Claude Code hook: only exit 2 denies; agent definitions are cached per session
**Insight:** a PreToolUse/SubagentStart hook that crashes or exits with any code other than 2 is non-blocking (fail-open), and edits to `.claude/agents/*.md` frontmatter (tools, hooks) are not seen by already-running sessions, so a new tool set or guard cannot be live-probed until restart.
**Rule:** ALWAYS pair a guard hook with an independent integrity check (sha256 record outside the repo) and unit-test the guard logic, because the hook alone fails open and live probes need a session restart.
**Evidence:** `scripts/agent/guard_agent_writes.py` → `confined_write_decision()`; `scripts/agent/specs.py` → `verify()`

### 2026-12-07 — red_check accepts only AC-n tags; verify with --base and no changed files stores nothing
**Insight:** `red_check.py` marks a test untagged unless its name matches `\bAC-\d+\b`, so an NFR test named "NFR-3 …" fails the RED gate; naming it "NFR-3 … AC-3 …" passes but makes the `-t 'AC-3'` acceptance selector also run the timing test. Separately, `verify.py run --label final --base wave1` with 0 changed files reuses results without recording typecheck/unit under `final`, so `acceptance.py --checks-label final` reports SKIPPED; `contracts` and `locked` are not part of the default set for an unchanged tree.
**Rule:** ALWAYS run the final gate as `verify.py run --label final --no-reuse` (no `--base`) plus an explicit `--checks contracts`, because only a full run records every check under the label; and extend `TAG_RX` with `NFR-\d+` instead of putting an AC id into an NFR test name, because the AC gate would otherwise depend on timing.
**Evidence:** `scripts/agent/red_check.py` → `TAG_RX`; `scripts/agent/verify.py run --label final --no-reuse`; run `20261207-194308-9e9a` (F001 slugify)

### 2026-12-08 — A subagent transcript ends on a tool call; ignore the harness handback tool
**Insight:** Context: analysing a session's subagents from `~/.claude/projects/<proj>/<session>/subagents/agent-<id>.jsonl`. Mistake: treating an empty final assistant text as "agent returned no result" and the injected `SubagentHandback` tool as a contract violation; both produced false flags. The report reaches the parent, not the subagent file, and every subagent calls the handback tool.
**Rule:** ALWAYS judge "no result" by a missing transcript or a failed launch status, and exclude `SubagentHandback` from tool-contract checks — because both are platform behaviour, not agent faults.
**Evidence:** `scripts/agent/session_report.py` (`HARNESS_TOOLS`, `flags()`); checked on sessions 0098eb01 and 48391540

### 2026-12-09 — red_check.py quirks when writing RED tests
**Insight:** only `AC-n` counts as a tag (an EC test must be named `EC-n (AC-m) …`); `--allow-green` needs the full test names; RTL `getBy*`/`findBy*` failures classify as `wrong_reason` (only AssertionError or NOT_IMPLEMENTED are red); and in zsh `--files $VAR` is not word-split, so vitest finds no files.
**Rule:** ALWAYS name EC tests with an AC tag, wrap presence checks in `waitFor(() => expect(queryBy…).not.toBeNull())`, and pass `--files` explicitly or from Python/bash arrays — because otherwise the RED check reports wrong_reason or INCOMPLETE.
**Evidence:** `scripts/agent/red_check.py` → `classify()`, `TAG_RX`

### 2026-12-09 — red_check.py: variadic --exclude swallows file args; no `timeout` on macOS
**Insight:** `red_check.py` for the server lane failed with "No test files found" because a variadic `--exclude` consumed the file arguments, and it shells out to `timeout`, absent on macOS.
**Rule:** Run vitest `--reporter=json` directly and classify with `red_check.classify`, or fix the arg order — because the script's failure looks like an empty RED set, not a CLI bug.
**Evidence:** `scripts/agent/red_check.py` (pr-risk-brief RED-A, 2026-12-09)

### 2026-12-12 — Skill benchmark is textual grading only; append_insight.py has no --help
**Insight:** `pnpm eval:benchmark` scores a skill with regex checks on the reply's code plus an LLM judge. The generated tests are never compiled, run or mutation-tested. Separately, `append_insight.py --help` treats `--help` as a file path and creates a file named `--help` from the template.
**Rule:** ALWAYS report skill-benchmark results as textual grading, not as test quality, and never pass `--help` to append_insight.py — because a "pass" says only that the text looks right, and the script writes the stray file into the working directory.
**Evidence:** evals/src/scoring/code-checks.ts, evals/src/scoring/llm-judge.ts (nothing runs vitest/tsc on outputs); stray ./--help removed 2026-12-12

### 2026-12-18 — Revising an approved spec or plan needs Status: draft first, and plan_lint needs the spec approved
**Insight:** `specs.py approve` accepts only `Status: draft`, and `plan_lint.py` fails with "spec not approved and intact" while the spec hash mismatches. An edited approved document therefore has to be set back to draft by hand, then spec first, plan second, then `verify` on both. `sed '0,/re/'` is GNU-only and silently did nothing on macOS, and a stray `cat > file` without a heredoc blocks the shell on stdin until the 120 s timeout.
**Rule:** ALWAYS flip the `Status:` header with a Python replace (asserting exactly one match), approve the spec before linting or approving the plan, and run `verify` on both afterwards — because a no-op `sed` or a half-approved pair leaves the guard rejecting every later write.
**Evidence:** `scripts/agent/specs.py` → `approve()`; `scripts/agent/plan_lint.py specs/export-to-ci`

### 2026-12-19 — SDD runner scripts fail in a git worktree; plan greps must exclude tests
**Insight:** `scripts/agent/snapshot.py` points `GIT_ALTERNATE_OBJECT_DIRECTORIES` at `--absolute-git-dir`/objects (the per-worktree dir), which does not exist, so `verify.py run` and `acceptance.py run` crash with "object directory ... does not exist" in an emdash worktree (objects live in `--git-common-dir`). Separately, a plan grep like `force:\s*true` over `ci/**/*.ts` also matches `rmSync(..., {force:true})` in tests.
**Rule:** ALWAYS report the runner as BLOCKED (never bypass or edit the harness) and verify with direct commands plus `specs.py verify` / `lock_tests.py verify`; write plan greps with a non-test glob — because a mechanical expect-0 criterion otherwise fails on unrelated fs calls.
**Evidence:** `scripts/agent/snapshot.py` → `_tree_once()`; `specs/export-to-ci-r2/plan.md` → T34.A1

### 2026-12-19 — The agent harness snapshot fails in a git worktree; the guard matches "agent-run" in Bash
**Insight:** `scripts/agent/snapshot.py` sets `GIT_ALTERNATE_OBJECT_DIRECTORIES` to `<absolute-git-dir>/objects`; in a linked worktree that dir (`.git/worktrees/<name>/objects`) does not exist, so `snapshot take`, and the `verify`/`acceptance` steps that need it, abort. Separately, the Bash guard blocks any command whose text contains the substring `agent-run` (for example `multi-agent-run`).
**Rule:** ALWAYS run the final harness checks from the main checkout (not a worktree) and create files that contain `agent-run` with the Write tool — because the harness cannot be edited and neither problem shows until the final gate.
**Evidence:** `scripts/agent/snapshot.py` → `_tree_once()`; command `python3 scripts/agent/snapshot.py take --label final`

## Recurring Errors & Fixes

### 2026-12-09 — run.py writes ONE global CURRENT.json, so a concurrent session silently redirects every default --run-dir
**Insight:** another session started its own run mid-task; `snapshot.py take`, `verify.py` and `lock_tests.py verify` with no `--run-dir` then used the other run (the `locked` check even vanished from the verify table instead of failing loudly).
**Rule:** ALWAYS pass `--run-dir <run>` explicitly to snapshot, verify, acceptance and lock_tests once more than one session can be active, and check `locked` appears in the verify table — because the defaults follow `~/.claude/agent-runs/CURRENT.json`, which any `run.py new` overwrites.
**Evidence:** `scripts/agent/run.py` → `current`; `~/.claude/agent-runs/CURRENT.json`
> **Update 2026-12-18:** the artifact-write guard (`scripts/agent/guard_agent_writes.py`) restricts only subagents (implementation-planner, spec-creator); the main session writes plan.md/spec.md without a bound run. Switching CURRENT.json to write as the main session was unnecessary and redirected the parallel feature's pointer; switch it only for a guarded subagent, restore it right after, and pass --run-dir explicitly.

> **Update 2026-12-18:** the same global pointer is shared by ALL git worktrees, and `guard_agent_writes.py` takes the spec-creator/planner allowed path from its `feature_dir`. Observed 3 times while writing `specs/multi-agent-review/spec.md`: the write was denied with "may only write specs/<other-feature>/spec.md" (first eval-pipeline, then export-to-ci twice) because a session in another worktree had run `run.py new`. Impact: the spec write is blocked and each re-bind (`run.py new --feature-dir`) silently redirects the other session's guard in turn. Temporary workaround: before resuming a spec/plan agent, `cat ~/.claude/agent-runs/CURRENT.json`; if `feature_dir` is foreign, ask the user to stop the other session, then run `run.py new --feature <name> --feature-dir <dir>` and re-check the pointer; NEVER overwrite another active session's pointer and NEVER bypass the guard. Harness (run.py, guard) was deliberately not changed; a per-worktree pointer is the proper fix.

### 2026-12-12 — Eval runner: `allowedTools: []` does not remove tools; content-only cases explored the repo
**Insight:** Context: content-only skill cases in evals/ (runClaude with no allowedTools, permissionMode "dontAsk", cwd = repo root). Mistake: the runner assumed an empty allow-list means no tools and only told the model "you have NO tools". `allowedTools` only auto-approves; read-only built-ins (Read, Glob, Artifact) still ran. Haiku tried to write the orchestrator tests into server/, read mocks.ts and spent all 7 turns with no code (0/3 with skill), and earlier reports said tools were disabled.
**Rule:** ALWAYS pass `tools: []` to the Agent SDK when a case must have no tools, and check `trace.tools` in records.jsonl before trusting a benchmark — because allowedTools/dontAsk only gate approval, so the tool list stays visible and turns are spent on exploration that differs between configurations.
**Evidence:** evals/src/runtime/run-claude.ts (tools: []); benchmark 2026-12-12T14-23-26-267Z records: orchestrator candidate 3/3 runs with Glob/Read, 7 turns, 0 expect(; smoke run after fix: tools [], 1 turn

### 2026-12-12 — Targeted isReviewStale benchmark (tools off): lift is real, cost is ~1.4-1.8x, n=3 is thin
**Insight:** Context: evals/ unit-testing, haiku-4-5 as task and judge, `tools: []`, cases "freezes the clock" + "review orchestrator", 3 runs per config. With skill 83% vs 50% without. isReviewStale: with skill 2/3 (A1-A3 and the A4 regex 3/3; one run failed the judge because a comment restated the code, "age 0 ms, far below 7 day threshold"); without skill 0/3 (A1 and A3 pass, A2 0/3: afterEach without `vi.useRealTimers()`; A4 0/3: no comments at all; the judge never ran, so coverage is unscored). Orchestrator 3/3 in both configs (it was 0/3 with the skill while tools were on). Cost with skill: output tokens about 1.4x, duration 1.6-1.8x, with 0 tool calls, so the extra comes from longer tests and a comment above every expect.
**Rule:** ALWAYS read an eval lift together with token and duration cost, and treat n=3 differences of one run as noise — because the skill added nothing on the orchestrator case yet cost 41% more output tokens, and results before the prompt/tool change (14-23-26 report) are not comparable with these.
**Evidence:** evals/results/benchmarks/2026-12-12T14-58-11-862Z/benchmark.md; records.jsonl `failed_checks` field; functional correctness and mutation score remain unverified until the execution grader exists

### 2026-12-18 — Agent write guard blocks spec-creator until the run is bound to the feature dir
**Insight:** spec-creator was refused with "BLOCKED by agent write guard" (only another feature's `spec.md` was writable) because no run was bound to the new feature.
**Rule:** ALWAYS run `python3 scripts/agent/run.py new --feature <slug> --feature-dir specs/<slug>` before spawning spec-creator or implementation-planner — because the guard allows writes only inside the bound feature dir.
**Evidence:** `scripts/agent/run.py new`, `guard_agent_writes.py`

### 2026-12-18 — Editing an approved spec breaks approval; re-approve from draft and check exit codes
**Insight:** a point edit to an approved `spec.md` makes `specs.py verify` fail (sha256 mismatch) and blocks the planner hook; `specs.py approve --by-user` refuses unless `Status: draft`. Piping approve/verify through `| tail` in an `&&` chain swallowed the failure and a commit was made before approval succeeded.
**Rule:** ALWAYS set `Status: draft`, run `approve --by-user`, then `verify`, and only then commit, without piping those commands through `tail` — because the pipe hides their non-zero exit codes.
**Evidence:** `scripts/agent/specs.py` → `approve`, `verify`

### 2026-12-18 — plan_lint rejects brace paths, hand-written Spec header and cmd lines outside the catalog
**Insight:** a planner-written plan.md failed `plan_lint` with 25 errors: `{a,b}` and `...`/`*` paths in `Files owned` are not expanded, so later `modify:` tasks never match the earlier `create:`; the `Spec:` header must be the bare path; `cmd:` accepts only `typecheck|unit|lint|contracts|integration|locked [pkg]`; a research or docs task outside Wave 0 must still cover an AC; an AC with no `test:` line needs one even when blocked.
**Rule:** ALWAYS run `python3 scripts/agent/plan_lint.py <feature-dir>` (directory, not plan.md) right after the planner writes the plan and list every file literally — because the lint matches path strings exactly and the planner does not run it itself.
**Evidence:** `scripts/agent/plan_lint.py` → `parse_tasks()`, `lint()`; `specs/export-to-ci/plan.md` T12/T16

### 2026-12-20 — A shared dev DB across worktrees silently skips new migrations
**Insight:** a Postgres container reused by another branch held a foreign migration with a later `created_at` than our `0018` (`_journal.json` `when`). Drizzle applies only migrations newer than the last applied timestamp, so `db:migrate` printed "migrations applied" but skipped 0018, and `GET /agents/:id/ci` returned 500 (`column "workspace_id" does not exist`).
**Rule:** ALWAYS run a worktree's manual smoke against its own fresh Postgres container (own name and port) — because a DB used by another branch can hold migrations our journal does not know, and Drizzle skips by timestamp without an error.
**Evidence:** `server/src/db/migrate.ts` → `migrate()`; `drizzle.__drizzle_migrations` (row 19 `created_at` > journal 0018 `when`); `docker run --name devdigest-ci-pg -p 127.0.0.1:5470:5432 pgvector/pgvector:pg16`

### 2026-12-20 — Another worktree's dev servers can occupy ports and answer your health checks
**Insight:** ports 3000/3001/3100/3101 were held by other worktrees' `next dev` and API. Our `next dev` died with `EADDRINUSE` in the log while `curl /health` returned 200 from the foreign API, and the browser showed code without our feature (no CI tab).
**Rule:** ALWAYS check the owner before trusting a local server: `lsof -a -p <pid> -d cwd -Fn` must point into the current worktree — because a 200 from the right port proves nothing about whose code is running. Stop only PIDs verified this way, never a broad `pkill -f`.
**Evidence:** `lsof -iTCP:<port> -sTCP:LISTEN -P`; `client.log` `EADDRINUSE`; free ports used: web 3200, API 3201

### 2026-12-20 — pr-self-review check:i18n resolves one translator per file, not per scope
**Insight:** a Next page with `const t = await getTranslations("meta")` in `generateMetadata` and `const t = await getTranslations("runs")` in the component made check:i18n report two false CRITICAL "missing translation key" (it took the last `t` declaration for every `t(...)` call).
**Rule:** ALWAYS give each `getTranslations`/`useTranslations` scope in one file its own variable name (e.g. `tm` for metadata) — because the checker is not scope-aware and a false CRITICAL blocks the push gate.
**Evidence:** `.claude/skills/pr-self-review/scripts/run_checks.py` → `T_DECL_RX`; `client/src/app/repos/[repoId]/multi-agent/page.tsx` → `generateMetadata`

### 2026-12-20 — Token-economy rules: one canonical section, enforced by scripts, not repeated per role
**Insight:** Context: adding token-saving rules to a harness that already had pieces of them (CONTEXT.md §3-4 compact results and progressive loading, implementers' targeted checks, planner single-agent default, `session_report.py` tokens by role). Mistake risk: restating the rules in every agent file and skill makes them drift and costs tokens on every spawn; and prose rules without a check are skipped (spec-creator has no Bash, so it cannot self-run a validator).
**Rule:** ALWAYS put a workflow-wide rule once in `.claude/agents/CONTEXT.md` §9, give a role file only its own one-line delta plus a pointer, and back it with a deterministic check run by the main session (`specs.py check`, `plan_lint.py` notes, `red_check.py` duplicate warning, `session_report.py` role share and cost) — because a rule an agent cannot execute and nobody verifies is not enforced. Check the agent's `tools` before telling it to run a script.
**Evidence:** .claude/agents/CONTEXT.md §9; scripts/agent/specs.py `spec_check`; scripts/agent/tests/test_economy.py; cost per role stays `null` until scripts/agent/tariffs.json has a sourced tariff.

## Session Notes

- 2026-12-18 — export-to-ci planning: plan approved (arch review PASS after D3 fix) and PV-1..PV-9 researched, T11 not started; see "plan_lint rejects brace paths, hand-written Spec header and cmd lines outside the catalog"

## Open Questions
