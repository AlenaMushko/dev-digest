# Exact script calls

All from repo root. `S=scripts/agent`. Wrap toolchain commands in `scripts/agent/with-env.sh <cmd>`.
Scripts that take `--run-dir` default to the CURRENT run; pass it explicitly after a resume.

| Step | Call | Output / exit |
|---|---|---|
| next feature dir | `python3 $S/specs.py next --slug <kebab> [--scope root\|server\|client\|reviewer-core\|mcp\|e2e] [--parent specs/F001-x]` | prints `specs/F00N-slug` (root = 2+ modules). `--parent` makes a sub-feature `F001-01-slug` |
| create run | `python3 $S/run.py new --feature <kebab> --feature-dir <dir> --plan <dir>/plan/PLAN.md --rule "<text>"…` | prints run dir; exit 0; NOT OK env → stderr WARNING ⇒ stop |
| current run | `python3 $S/run.py current` | run dir; exit 1 = none |
| register agent | `python3 $S/run.py register --agent-id <id> --label <l> --role <role> [--wave W] [--task T]… [--status ok\|failed] [--rerun-of ID]` | after every subagent |
| spec lint | `python3 $S/specs.py lint` | exit 1 on errors |
| approve (user said yes) | `python3 $S/specs.py approve <dir>/spec/SPEC.md --by-user` · same for `plan/PLAN.md` | PLAN only while SPEC approved+intact; Open questions must be empty |
| approval intact? | `python3 $S/specs.py verify <doc>` | exit 0 OK |
| plan lint | `python3 $S/plan_lint.py <feature-dir> [--run-dir D]` | exit 0 = nothing to fix |
| RED check | `python3 $S/red_check.py --files <test files…> --label wave0 [--allow-green NAME…]` | 0 ok · 1 wrong_reason/green/untagged · 2 could not run · 3 env |
| lock | `python3 $S/lock_tests.py lock --files <test files…>` | writes `<run>/locked-tests.json` + seal |
| relock (user approved) | `python3 $S/lock_tests.py lock --files … --relock --by-user --reason "<why>"` | only after explicit approval |
| lock intact? | `python3 $S/lock_tests.py verify` | 0 only if every locked file matches |
| snapshot | `python3 $S/snapshot.py take --label <l>` | prints `<tree12>.<raw8>.<env8>` state id; take only when no implementer is writing |
| snapshot diff | `python3 $S/snapshot.py diff --from <A\|HEAD> --to <B>` | change manifest + patch |
| stored state id | `python3 $S/snapshot.py state --label <l>` | |
| verify | `python3 $S/verify.py run --label <l> [--base HEAD\|<label>] [--packages server,client] [--checks typecheck,unit,lint,contracts,integration] [--no-reuse]` | 0 PASS · 1 FAIL · 2 INCOMPLETE · 3 BLOCKED_ENV. Adds `locked` automatically |
| approval evidence | `{ specs.py verify <SPEC>; specs.py verify <PLAN>; echo "state_id: $(snapshot.py state --label final)"; } > <run-dir>/checks/approval.txt` | before the final reviewers; plan-verifier reads it |
| acceptance | `python3 $S/acceptance.py run --plan <PLAN.md> --section T3 --section T4 --label <l> --checks-label <verify label>` | statuses PASS/FAIL/SEMANTIC/BLOCKED_ENV/ERROR/SKIPPED |
| record arch verdict | `python3 $S/evidence.py record-arch --manifest <change manifest json> --verdict PASS\|PASS_WITH_WARNINGS\|BLOCK` | lets pr-self-review skip repeated onion/frontend checks |
| metrics | `python3 $S/metrics.py …` | optional, at the end |

Labels used by this skill: `baseline`, `wave0`, `wave<N>`, `final`, `fix<R>` (R = round), `resume<K>`.
Anything exit ≠ 0 is a stop condition for the phase; report the command, exit code and the last lines of its log.

Final gate: run `verify run --label final --no-reuse` WITHOUT `--base` (a `--base` run with 0 changed files records nothing under the label), then `--checks contracts` explicitly.
A test named only `NFR-n` fails `red_check.py` (`TAG_RX` accepts `AC-n` only): ask the user before extending it, never smuggle an AC id into the name.
