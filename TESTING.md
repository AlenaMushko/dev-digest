# Testing & CI strategy

DevDigest is four independent packages (no workspace), so testing is organised
as **one suite per package**, each with its own CI workflow, runner, and path
filter. A package's suite runs only when that package (or a package it depends
on at type-check time) changes.

## Philosophy — typological, not exhaustive

We do **not** chase line coverage. Each suite covers the *kinds* of things that
can break in that layer — one happy path plus the edge that actually matters per
workflow — and deliberately skips the rest. Concretely:

- **Test behaviour at the seams**, not implementation details. Routes, adapters,
  contracts, the review pipeline, the rendered component.
- **Mock the outside world.** LLMs, GitHub, and git are stubbed via
  `server/src/adapters/mocks.ts` so unit tests are hermetic and key-free.
- **One real integration per data-backed workflow**, against a real Postgres —
  not a mock DB — because the bugs there live in SQL, migrations, and wiring.
- **A few end-to-end browser flows** over the *main* user journeys, on seeded
  data, with no LLM in the loop.

If a test wouldn't catch a class of regression we care about, we don't write it.

## Suite map

| Suite | Package | Kind | Runner | Workflow | Docker? |
|-------|---------|------|--------|----------|---------|
| client | `client/` | component / unit (jsdom) | vitest | `client.yml` | no |
| server-unit | `server/` | unit (hermetic) | vitest | `server-unit.yml` | no |
| server-integration | `server/` | integration (real Postgres) | vitest | `server-integration.yml` | **yes** |
| reviewer-core | `reviewer-core/` | unit (engine) | vitest | `reviewer-core.yml` | no |
| mcp | `mcp/` | unit + in-memory MCP client + stdio spawn | vitest | `mcp.yml` | no |
| e2e web | `e2e/` | browser e2e (deterministic) | agent-browser + `run.ts` | `e2e-web.yml` | yes (stack) |
| contracts | `server/` + `client/` `src/vendor/shared` | guard: both Zod contract copies are byte-identical | `scripts/check-contracts.sh` | `contracts.yml` | no |

## What each suite covers

**client** — components render and react to interaction (React Testing Library
+ jsdom). `fetch` is mocked; no API, DB, or browser. Covers the PR-review
surface (list, diff, findings, run controls) and the agent editor.

**server-unit** — the DB-free majority: adapters, prompt assembly, grounding,
repo-intel ranking & indexing, pricing, route smoke. The `typecheck` job also
runs on Windows, which doubles as the `@ast-grep/napi` prebuilt gate (install
fails there if the win32 prebuilt is missing).

**server-integration** — the `*.it.test.ts` files. Each starts a real Postgres
(pgvector) via testcontainers, builds the Fastify app, migrates + seeds, and
drives routes end-to-end: reviews + run lifecycle (incl. grounding), agents CRUD,
repo-intel symbol clamping, pulls comments, settings models. They self-skip when
Docker is unavailable.

**reviewer-core** — the pure engine: `toReview` selection, prompt construction,
and a `run` with a stubbed model → grounded findings. No DB / GitHub / FS.

**e2e web** — see `e2e/README.md`. Deterministic agent-browser flows over the
main journeys (boot → PR list → PR detail; agents) against a real seeded stack.
No `chat`, no model key.

## Running locally

```sh
# per package
cd client        && pnpm test           # + pnpm typecheck
cd reviewer-core && npm test
cd mcp           && npm test            # + npm run typecheck

# server — the unit/integration split (see note below)
cd server && pnpm exec vitest run --exclude '**/*.it.test.ts'   # unit, no Docker
cd server && pnpm exec vitest run .it.test                      # integration, needs Docker
cd server && pnpm test                                          # both

# browser e2e (needs the full stack + agent-browser CLI)
./scripts/dev.sh
npm i -g agent-browser && agent-browser install
cd e2e && npm install && npm test

# pr-self-review skill scripts (stdlib python, throwaway git repos, no CI job)
python3 -m unittest discover -s .claude/skills/pr-self-review/tests
```

## Push test gate (mechanical, before `git push`)

A deterministic command hook refuses a push when the unit tests of the affected packages
fail. No LLM, no network: `scripts/agent/guard_push_tests.py` (tests:
`python3 -m pytest scripts/agent/tests/test_guard_push_tests.py`). It is independent of
`pr-self-review` (`guard_pr.py`), which stays an optional prompt-based review.

**Architecture.** One implementation, two registrations:

| Entry | Registered in | Sees | Deny |
|---|---|---|---|
| Claude Code `PreToolUse` (Bash) | `.claude/settings.json` (timeout 2700 s) | the Bash command text | exit 2 + stderr |
| git `pre-push` | `scripts/git-hooks/pre-push` (`git config core.hooksPath scripts/git-hooks`) | exact ref lines from git | exit 1 |
| by hand | `python3 scripts/agent/guard_push_tests.py --check` | every unpushed commit | exit 1 |

`pre-push` runs this gate first, then the `pr-self-review` gate (it keeps its own refs copy
of stdin). A test failure therefore never reaches the paid headless review.

**What is a push.** The command text is only parsed, never executed: quotes, comments and
heredocs are data (a heredoc fed to `bash`/`sh` is code), `&&` `||` `;` `|` `$(...)`
backticks and `bash -c` / `eval` are followed, as are `git -C/-c`, env prefixes and wrappers
(`sudo`, `timeout`, `xargs`...), and git aliases (`git config --get alias.<name>`).
`--dry-run` and deletion-only pushes (`--delete`, `:ref`) are skipped. `--tags`, `--all`,
`--mirror` and mixed delete + publish pushes are gated.

**Fixed commands** (argv arrays, `shell=False`, run in the package dir, minimal env: only
`PATH HOME TMPDIR LANG LC_ALL SHELL` plus `CI=1 NODE_ENV=test NO_COLOR=1`, so no API keys; 600 s
per suite, own process group killed on timeout):

| Package | Command |
|---|---|
| reviewer-core | `node_modules/.bin/vitest run --passWithNoTests` |
| mcp | `node_modules/.bin/vitest run --passWithNoTests` |
| server | `node_modules/.bin/vitest run --exclude '**/*.it.test.ts'` |
| client | `node_modules/.bin/vitest run` |

Excluded: `*.it.test.ts` (Docker/Postgres), `e2e/` (browser), `evals/` (paid LLM), typecheck, lint.

**Which packages.** Changed paths = files of the outgoing commits (git: `remote..tip`, or commits
not on any remote for a new branch; Claude hook: every unpushed local commit) plus uncommitted
changes (the tests run on the working tree). Mapping: `server/`, `client/`, `mcp/` -> itself;
`reviewer-core/` -> reviewer-core + server (consumed as TS source); `*/src/vendor/shared/**` ->
all four; `docs/agent-prompts/**` -> server; `e2e/ evals/ specs/ .claude/ docs/ *.md` -> none;
any other path (root config, CI, scripts) -> all four. Package manifests, lockfiles and tsconfig
follow their package. If the change set cannot be determined (remote tip missing locally, > 300
commits, git error) all four suites run.

**Fail closed.** A failing suite, timeout, missing `node_modules/.bin/vitest`, git error, bad
hook input or any exception denies. The message shows only package, status, exit code, vitest's
own counters and safe relative test-file names, plus the fixed re-run command; raw output is
never printed. There is no env-var bypass and no result cache; `git push --no-verify` skips only
the git hook (the Claude hook still runs).

**Why suites can run twice.** A push made through Claude Code with the git hook installed runs
the same lane in both hooks. Not de-duplicated on purpose: any "already tested" stamp is a stale
cache that `--no-verify`, a rewritten commit or a dirty tree could turn into a silent bypass.
Cost is ~45 s for all four suites (reviewer-core 1 s, mcp 4 s, server 12 s, client 25 s).

**Limitations.**
- Tests run on the working tree, not on the pushed commit: a dirty tree can hide a red commit.
  A pushed commit that is not the checked-out HEAD is denied.
- git runs `pre-push` for `--dry-run` too and does not say so: the git hook tests a dry run
  (verified), the Claude hook skips it.
- Under `bash script.sh` or a binary that pushes internally the command text shows no push.
- `git -C other-repo push` is gated against the project repo, not `other-repo`.
- The hook is registered in `.claude/settings.json`; sessions started before that edit must be
  restarted. Hooks fail open on a crash, so the script catches everything and exits 2 itself.

**Evidence.** Controlled demonstration (2026-12-14, throw-away repo + local bare remote, real
`pre-push`, real `git push`; NOT a naturally occurring incident): a committed
`expect(1+1).toBe(3)` test -> push refused with
`mcp: FAIL (exit 1) - Tests: 1 failed | 1 passed (2); failed files: test/broken.test.ts`,
remote ref unchanged; same gate via hook JSON -> exit 2; failure removed -> push accepted.
Reproduce: a script that builds the repo, installs the two hook files and
`core.hooksPath`, with `PR_SELF_REVIEW_RUNNING=1` so the LLM stage is skipped.
To collect a **natural** case: keep the gate on in normal sessions and, when it blocks a real
push, record the date, branch, which suite failed and what the agent tried (the first
`BLOCKED by push test gate` block from the transcript) in `INSIGHTS.md` via the
`engineering-insights` skill. None has been observed yet.

## Conventions

- **Integration tests end in `*.it.test.ts`.** The unit lane excludes that glob
  (`vitest run --exclude '**/*.it.test.ts'`); the integration lane selects only
  it (`vitest run .it.test`). A DB-backed test that imports `test/helpers/pg.ts`
  must use the `.it.test.ts` suffix.
- **`server/package.json` is `skip-worktree`** (a local variant diverges from the
  committed file). CI therefore invokes the split with
  `pnpm exec vitest run …` rather than relying on committed `test:unit` /
  `test:integration` scripts.
- **Hermetic by default.** Reach for `src/adapters/mocks.ts` (MockLLMProvider,
  MockGitClient) rather than real network/keys.
- **E2E flows are deterministic batch JSON** (`e2e/flows/*.flow.json`) using
  only `--url` / `--text` / `find` locators — never the AI `chat` command.
- **CI is path-filtered per package.** Cross-package source aliases are encoded
  in each workflow's `paths:` (e.g. `reviewer-core/**` triggers `server-unit`
  because the server type-checks against `../reviewer-core/src`).
- **`server/clones/**` is runtime data** (git-ignored) and never collected by
  any suite.
