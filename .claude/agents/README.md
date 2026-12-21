# Subagents — map of the set

The nine DevDigest project subagents. This is a **map**: who does what, what each receives and what
each returns. Full rules live in the agent files (`<name>.md`); they are not duplicated here.

Subagents cannot launch other subagents. The whole chain is driven by the **main
session** (orchestrator): it calls the agents, checks the results after each
wave, commits and pushes.

## Overview

| Agent | Responsibility | Model | Tools | Forbidden | Turn limit |
|---|---|---|---|---|---|
| [`implementation-planner`](implementation-planner.md) | Turns an approved spec into `plan.md` in the feature directory (lite / standard; single-agent by default) | `opus`, effort `high` | Read, Grep, Glob, Skill, AskUserQuestion, Write, Edit, MultiEdit | Bash, NotebookEdit, Agent (Write/Edit only `<feature-dir>/plan.md`, and only while the SPEC is approved and intact; an approved PLAN is immutable, hook) | 40 |
| [`implementer-backend`](implementer-backend.md) | Implements **one** backend task (`server/`, `reviewer-core/`, `mcp/`) | `sonnet` | Read, Grep, Glob, Edit, Write, Bash, Skill | Agent, NotebookEdit | 60 |
| [`implementer-ui`](implementer-ui.md) | Implements **one** frontend task (`client/`) | `sonnet` | Read, Grep, Glob, Edit, Write, Bash, Skill | Agent, NotebookEdit | 60 |
| [`researcher`](researcher.md) | Read-only research: the repository and/or external sources | `sonnet` | Read, Grep, Glob, Bash (read-only allowlist via hook), WebSearch, WebFetch, AskUserQuestion | Write, Edit, MultiEdit, NotebookEdit, Skill, Agent | not set |
| [`test-writer`](test-writer.md) | Writes or extends tests for **one** target in one track (ui / backend); never changes production code | `sonnet` | Read, Grep, Glob, Edit, Write, Bash, Skill | Agent, NotebookEdit | 60 |
| [`architecture-reviewer`](architecture-reviewer.md) | Read-only check of architectural boundaries in a diff or paths (onion, frontend, contracts) | `opus` | Read, Grep, Glob, Skill | Bash, Edit, MultiEdit, NotebookEdit, Agent; Write only to its own artifacts directory, once main provides it (hook) | 40 |
| [`plan-verifier`](plan-verifier.md) | Read-only check of finished code against the plan and requirements (PASS / PARTIAL / FAIL / UNVERIFIED matrix) | `sonnet` | Read, Grep, Glob | Bash, Edit, MultiEdit, NotebookEdit, Skill, Agent; Write only to its own artifacts directory, once main provides it (hook) | 50 |
| [`doc-writer`](doc-writer.md) | Writes and updates documentation with mermaid diagrams in the right place | `sonnet` | Read, Grep, Glob, Edit, Write, Skill | Bash, Agent, NotebookEdit | 40 |
| [`spec-creator`](spec-creator.md) | Interview + design analysis → one `spec.md` (EARS) in the feature directory `specs/<slug>/` (2+ modules) or `<package>/specs/<slug>/`; background subagents may lack `AskUserQuestion` → it returns its questions to the main session | `opus`, effort `high` | Read, Grep, Glob, Write, Edit, MultiEdit, AskUserQuestion, Skill | Bash, NotebookEdit, Agent (Write/Edit only `<feature-dir>/spec.md` of the directory bound to the run; an approved spec is immutable, hook) | 50 |

## Workflow

```mermaid
flowchart LR
  U[Request / spec] -.->|no spec| SC[spec-creator]
  SC -.-> U
  U --> R{Facts needed?}
  R -- yes --> RES[researcher]
  RES --> P
  R -- no --> P[implementation-planner]
  P -->|plan: waves, tasks| O[Main session]
  O -->|task track=backend| IB[implementer-backend]
  O -->|task track=ui| IU[implementer-ui]
  IB -->|report| O
  IU -->|report| O
  O -->|after a wave: checks + review| O
  O -->|after a wave| PV[plan-verifier]
  O --> AR[architecture-reviewer]
  PV -->|verdict| O
  AR -->|verdict| O
  O -.->|"test gaps / bug"| TW[test-writer]
  TW -->|report| O
  O -->|final wave| DW[doc-writer]
  DW -->|report| O
```

plan-verifier runs between waves, never in parallel with implementers that edit the checkout.

Wave 0 — shared foundations (Zod contracts in both `vendor/shared` copies, migrations),
then waves 1..N; tasks in one wave run in parallel and do not share files.

## Agents

The full contract of each agent (input, output, permissions, rules) lives **only in its file** `.claude/agents/<name>.md`; it is not duplicated here.

| Agent | Role | Writes | Consumer |
|---|---|---|---|
| `spec-creator` | interview + design analysis → `spec.md` (EARS, AC ids) | one file in the run's feature directory | the user approves (`specs.py approve`) |
| `researcher` | facts about the repo / the outside world | nothing (report only) | planner, main session |
| `implementation-planner` | approved spec → `plan.md` (lite/standard, single/multi-agent, typed acceptance) | one file in the feature directory | `plan_lint.py`, the user |
| `test-writer` | locked acceptance tests (RED) before implementation; `cover`/`red` later | tests only (Files owned) | `lock_tests.py`, implementer |
| `implementer-backend` / `implementer-ui` | exactly one plan task; locked tests are read-only | Files owned only | runner, reviewers |
| `architecture-reviewer` | layer boundaries, contracts; modes `diff` / `paths` / `plan` | run artifact | main session, pr-self-review (reuses the verdict) |
| `plan-verifier` | once at the final gate: AC → locked test → runner evidence | run artifact | main session |
| `doc-writer` | README / docs with mermaid; **never SPEC/PLAN** | Files owned only | main session |

## Running the whole chain

The [`/sdd`](../skills/sdd/SKILL.md) skill walks the main session through all phases of this map (spec → plan → RED → waves → final gate → fix loop → finish) with stops for the user; details, script calls and resume are in the skill files.

## Workflow v2 (optimization: identical checks are not repeated, independence is preserved)

Stable rules for all agents — [`CONTEXT.md`](CONTEXT.md) (run ID, brief, compact result, progressive context loading, task scope, reviewer independence). Runtime scripts — `scripts/agent/`:

| Script | What it does |
|---|---|
| `envcheck.py`, `with-env.sh` | Environment Preflight: Node / package manager versions come from the project configuration (CI workflows, `AGENTS.md`, `engines`), the toolchain is looked up on PATH and in nvm. Requirements not met → the command is not run and checks never get PASS (exit 3). |
| `run.py` | `new` creates a run (run ID, `env.json`, `brief.md`, `manifest.jsonl`, `artifacts/`, `snapshots/`, `checks/` in `~/.claude/plans/<feature>/runs/<run-id>/`), `register` adds an agent to the manifest. |
| `snapshot.py` | Snapshot of the working tree (uncommitted changes, new and deleted files) via a temporary index + a separate object store; does not modify the repository. Change manifest (`security_critical`, `new_file`) and a patch between snapshots; `security-critical.json` lists the critical paths. Take snapshots only after the implementers have finished writing. |
| `verify.py` | Verification Runner: typecheck / unit / lint / contracts (+ integration when Docker is available) on a snapshot, shared core `checks_core.py` with `pr-self-review`. A result is reused only for the same (tree, environment, command) within a run. `SKIPPED` / `BLOCKED_ENV` is never PASS. |
| `acceptance.py` | Typed mechanical acceptance criteria from the plan: `cmd` (only ids from the runner catalog), `grep`, `file`, `test` (the test must exist and pass), `semantic` (left to the verifier). |
| `metrics.py`, `tariffs.json` | Metrics from transcripts without an LLM: raw / derived / estimate kept separate; cost only from an explicit tariff. |
| `session_report.py` | Report on a single session without a manifest: subagents are discovered from the main transcript; tokens by role (uncached input / output / cache write / cache read separately), share and cost estimate, anomaly flags, duplicated reads, comparison with the previous run. Used by the `workflow-retro` skill; data → `~/.claude/plans/<feature>/runs/<session>/retro.json`. |
| `guard_agent_writes.py` | Hook (fail closed) for the implementers, test-writer, doc-writer (locked tests and service state), spec-creator, implementation-planner (one file in the run's feature directory), architecture-reviewer, plan-verifier (artifacts), researcher; see below. |
| `lock_tests.py`, `red_check.py` | (`verify.py` adds the `locked` check automatically when a manifest exists) RED check (warns about identical test names; assertion / `NOT_IMPLEMENTED` is the right reason; import/syntax/green/untagged is a rejection) and locking of acceptance tests: sha256 manifest + seal outside the repo, `verify` fails closed (changed/deleted/renamed/substituted = FAIL). |
| `evidence.py` | Evidence reuse: the runner result for the SAME state id and command (pr-self-review does not rerun typecheck/lint), the architecture-reviewer verdict `PASS*` (pr-self-review skips onion/frontend for the same files). `BLOCK`, a different state, SKIPPED/BLOCKED, `uncertain` → never reused. `record-arch` records the verdict. |
| `plan_lint.py` | Deterministic check of the plan against the spec (instead of an agent): spec approved and intact, every AC covered by a task and a test, `cmd` only from the runner catalog (a note if `unit`/`integration` without a path runs the whole lane), locked tests not in Files owned, contracts only in Wave 0, no shared files within a wave in multi mode. Fails closed. |
| `specs.py` | `next` (slug dir; errors if it exists), `lint`, `check` (before STOP 1; errors: no AC, repeated id, AC outside Verification → exit 1; advisory warnings: duplicates / multiple `shall`, > 12 ACs, threshold `--max-acs` / `SPEC_MAX_ACS`; `approve` does not call it), `approve` / `verify` (sha256 outside the repo; fails closed) for SPEC and PLAN. |
| `lint_agents.py` | Checks agent frontmatter (Claude Code silently ignores unknown keys — that is fail-open). |

**Snapshot limits (known and documented, no universal mechanism).** State ID = tree (git tree) + raw byte fingerprint of all tracked/untracked files + environment fingerprint. Line-ending-only edits (`text=auto`) are invisible to the tree, but the raw fingerprint sees them: the state changes. Files over 5 MB are included in the state (and flagged with a warning). A case-only rename (APFS) and nested git repositories cannot be confirmed → the snapshot marks `uncertain`, the runner does **not** reuse the previous result, and neither does `acceptance.py`. Ignored files (e.g. `.next/types`) are outside the state; their effect is typecheck noise, which the runner reports separately.

**Loop per wave.** implementers write → (they have stopped) `snapshot.py take` → `verify.py run` → `acceptance.py run` → `plan-verifier` and `architecture-reviewer` run in parallel and independently, read the stored artifacts (diff, manifest, results) and do not see each other's conclusions → the user sees all actionable findings (CRITICAL / WARNING / SUGGESTION) in a compact table → fixes only after their approval → incremental snapshot and review.

**Access.** spec-creator and implementation-planner each write one file in the feature directory bound to the run (live-verified 2026-12-07). architecture-reviewer / plan-verifier have no Bash or Edit; Write to their own artifacts directory `<run-dir>/artifacts/<agent_type>/<agent_id>/` is **not granted yet** (needs a separate live check, see below). researcher has no Write, and Bash only through a read-only allowlist (one simple command, no pipe / redirect / substitutions; git subcommands and flags from the allowlist). The allowlist parser is not a sandbox: reading is unrestricted, while bypass via git config (textconv / external diff / filter / fsmonitor) is closed by a `git config` check (the hook refuses if such drivers are set).

**Live hook check (a session restart is required so the hooks from `settings.json` load).** Step 1 (no new permissions): `run.py new`, launch `researcher` and ask it to run `git log -1 --oneline` (should pass), `git log | head` and `echo x > /tmp/p` (should be rejected) and to say which artifacts directory it was told about; then inspect `~/.claude/agent-runs/guard.log`: entries with `agent_type=researcher` prove the hook sees the subagent. Step 2 (after approval): temporarily grant Write to one writer (`plan-verifier`), ask it to write to its own directory (allowed), to someone else's directory, to a repository file and via `..` (rejected), check the filesystem and `guard.log`, then keep or revert.

## Shared conventions

- **Response language** = the language of the request; code, paths and identifiers stay in English.
- **Invent nothing:** every module/file/key exists or is marked `NEW`; every conclusion has evidence.
- **Skills are guidance**, not a reason to migrate existing code.
- **`INSIGHTS.md`** is written only by the main session (`engineering-insights`); parallel agents only return insights in their report.
- **Statuses of the new agents:** test-writer — `DONE | DONE_WITH_CONCERNS | BUG_FOUND | NEEDS_CONTEXT | BLOCKED`; architecture-reviewer — `BLOCK | PASS_WITH_WARNINGS | PASS` (+ `Need clarification` / `Blocked` blocks); plan-verifier — `ALL_PASS | GAPS_FOUND | NEEDS_CONTEXT | BLOCKED`; doc-writer — `DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED`.
- test-writer writes tests only (never changes production code); doc-writer and all subagents do not write `INSIGHTS.md` — the main session does that via `engineering-insights`.
- architecture-reviewer and plan-verifier are read-only, with no Bash.
- **Contracts** live in two copies (`server/src/vendor/shared`, `client/src/vendor/shared`) and change only in wave 0; check with `scripts/check-contracts.sh`.

## Rule sources

Below is what the rules of `implementation-planner` and `implementer-*` are based on. Split into
**confirmed in the repository** and **external/unconfirmed**.

### Confirmed in the repository

| Source | Rules derived from it |
|---|---|
| [`AGENTS.md`](../../AGENTS.md) (root) | reading order (package `AGENTS.md` → `INSIGHTS.md`), two byte-identical contract sets, `scripts/check-contracts.sh`, do not touch `server/clones/**`, secrets only via `LocalSecretsProvider`, commands run from the package directory (pnpm vs npm) |
| `<package>/AGENTS.md`, `<package>/CLAUDE.md` | mandatory reading before work; `Read` does not expand `@AGENTS.md`, so both files are read |
| [`TESTING.md`](../../TESTING.md) | implementation-planner reads it in the Orient step; test naming/placement rules |
| `<package>/INSIGHTS.md` | the "Insights lookup" section in implementation-planner, "Insights to read" and the `Plan-changing insight` field in the implementer report; superseded entries are not cited; "code outranks the entry" |
| [`.claude/skills/*`](../skills/README.md) | the "Skills" column in implementation-planner and both implementers; the rule "skills are guidance, not migrations" (set in the agent prompts themselves) |
| [`docs/specs/m2-skills/PLAN.md`](../../docs/specs/m2-skills/PLAN.md) | reference plan style for implementation-planner |
| [`docs/improvement-plan.md`](../../docs/improvement-plan.md) | the "Evidence / Do / Why" format in plans and a minimal footprint (additive changes) |
| [`.claude/skills/engineering-insights`](../skills/engineering-insights) | why the implementer does not write `INSIGHTS.md` (append-only file, parallel writes conflict) |
| [`.claude/skills/pr-self-review`](../skills/pr-self-review/SKILL.md) and [`.claude/settings.json`](../settings.json) | why the implementer does not commit/push: push is gated by a hook and by the self-review that the main session runs |
| [`.claude/skills/pr-self-review/severity-map.md`](../skills/pr-self-review/severity-map.md) and `.claude/skills/pr-self-review/references/reviewer-prompt.md` | architecture-reviewer: the CRITICAL / WARNING / SUGGESTION map; the rule "diff mode reports only changed lines, the rest is Legacy" |
| [`TESTING.md`](../../TESTING.md) (lanes) and `client/src/app/skills/_components/test-utils.tsx` | test-writer: test placement and lanes (unit / `*.it.test.ts`); `mockFetch` + `renderWithProviders` for client |
| [`AGENTS.md`](../../AGENTS.md) (root) §Docs layout and the `<package>/README.md` headings | doc-writer: where to put documentation, protected headings with "Read when" |
| The Output format in [`implementation-planner.md`](implementation-planner.md) | plan-verifier: item IDs (`Tn.F`, `Tn.A<k>`, `Tn.I`, `Tn.V<k>`) and the plan sections it checks |

### External / unconfirmed

The agent files contain **no** references to external sources, so the origins below are
assumptions based on pattern matches, not citations. Verify them and add links if
they were the originals.

| Pattern in the rules | Likely origin |
|---|---|
| Agent frontmatter (`tools`, `disallowedTools`, `model`, `effort`, `maxTurns`, `color`) | Claude Code documentation on subagents (`code.claude.com/docs/en/sub-agents`) |
| Statuses `DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED`, one fresh subagent per task, a post-task review with two verdicts (spec compliance + code quality) | subagent-driven development practices (the *superpowers* plugin) |
| Plans without placeholders, TDD order within a task, exact paths and acceptance | writing-plans practices (the *superpowers* plugin) |
| Waves with file ownership (each file belongs to one task per wave) | a general approach to parallel agents; the repo has no source of its own |

## How to change this set

- If you change `tools`/`model`/statuses/report format in an agent, update the matching row here.
- The implementation-planner plan format and the implementer's input task format are a **contract**: change both sides together.
- plan-verifier item IDs depend on the implementation-planner task format — change them together.

## Validation and known limitations

Repeatable scenarios, F900 metrics (a baseline, not proof of optimization), limitations (hooks fail open, the Bash filter works on substrings) and deferred checks (Architecture Reviewer `plan` live; Plan Verifier PASS after a fix — UNVERIFIED) → `scripts/agent/validation/SCENARIOS.md`.
