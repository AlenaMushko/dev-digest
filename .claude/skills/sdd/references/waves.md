# Waves, parallel implementers, wave failures (phases 4–5)

## Ownership (parallel safety)
- Before launching a wave, take every task's `Files owned` from the plan and check pairwise: **no path owned by two
  tasks of the same wave** (compare as exact paths and as directory prefixes; globs expand first).
  `plan_lint.py` checks this in multi-agent plans; re-check anyway after any plan-affecting change.
- Overlap found ⇒ do not launch. Split the wave: move the later task (or the shared file's writer) to the next wave
  and make the dependent task depend on it; if the plan is approved this is a plan amendment → ask the user, never
  reorder silently.
- One task = one fresh agent (`implementer-backend` for server/, reviewer-core/, mcp/; `implementer-ui` for client/).
  Contracts only in Wave 0, in both `vendor/shared` copies; `scripts/check-contracts.sh` must pass after Wave 0.
- Launch the wave's tasks in a single message (parallel). Prompt = task id, goal, Files owned, acceptance, verify
  commands, brief path, "locked tests are read-only". Wait for all to finish before any snapshot.

## After each wave (G5)
```
snapshot take --label wave<N> → verify run --label wave<N> --base <previous label> → acceptance run (this wave's sections)
```
All PASS (SEMANTIC items are left to plan-verifier in phase 6) → next wave. Otherwise:

## Failure signature and limit
- Failure signature = `<check id>|<package>|<failing test name or first error line>`; record each in
  `sdd-state.json → wave_failures[<wave>]`.
- Attempt 1: spawn a fresh implementer for ONLY the failing task with the failing log excerpt (path, not paste).
- The **same signature twice** (after one fix attempt) ⇒ STOP: report signature, both attempts' summaries, the
  suspected cause (plan gap, spec gap, wrong locked test, env). Do not try a third time. The user decides.
- A different signature after a fix counts as new, but a wave has at most **2 fix attempts in total**; then stop too.
- A failure that needs a locked test, SPEC or PLAN change is never fixed here → `NEEDS_CONTEXT` to the user
  (`lock_tests.py lock --relock --by-user` only after approval).
- A locked-integrity failure (`verify` check `locked`) is a stop with a security-style report, never retried.
- Guard denial of an implementer write = the plan's Files owned is wrong or the agent strayed: stop, show the denial.
