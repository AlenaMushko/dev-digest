# State file and resume

## `<run-dir>/sdd-state.json` (written by the main session after every phase and wave)
```json
{
  "schema": 1,
  "run_id": "20261207-101500-ab12",
  "feature": "blast-radius", "feature_dir": "specs/F012-blast-radius",
  "input": {"kind": "spec-path|feature-dir|idea", "prompt": "…", "designs": ["/abs/a.png"]},
  "phase": "5-green", "wave": 2, "next_action": "launch wave 3 (tasks T5,T6)",
  "branch": "lab-5-sdd", "head": "<git rev-parse HEAD>",
  "state_id": "<last snapshot state id>", "snapshot_label": "wave2",
  "hashes": {"spec_sha256": "…", "plan_sha256": "…", "locked_manifest_sha256": "…"},
  "stops_passed": ["spec", "plan"],
  "coverage": "ok|amended|waived|n/a",
  "wave_failures": {"wave2": ["unit|server|AC-3 …"]},
  "fix_rounds": 0, "escalations_used": 0,
  "open_findings": [], "deferred": [], "backlog": []
}
```
Hashes are copied from `specs.py verify` / the approvals record and `lock_tests.py verify`; never recomputed to
"match". Write atomically (temp file + rename). Do not store secrets or full logs.

## Resume `/sdd --resume <run-id>`
The run dir is `~/.claude/plans/<feature>/runs/<run-id>/` (find with `ls ~/.claude/plans/*/runs/<run-id>`).

1. Load `sdd-state.json`; missing/invalid ⇒ refuse (report), never guess a phase.
2. Re-point the write guard: write `~/.claude/agent-runs/CURRENT.json` as `run.py new` does
   (`{"run_id","feature","run_dir","feature_dir"}`), because writers are bound to it. First check that `run_dir`
   exists and its `feature_dir` equals the state's; otherwise refuse (never bind the guard to another run).
3. Integrity (all must hold, fail closed):
   - `git rev-parse --abbrev-ref HEAD` equals `branch`; `git merge-base --is-ancestor <head> HEAD` (history only grew).
   - if phase ≥ 3: `specs.py verify <SPEC>`; if phase ≥ 4 (plan approved): `specs.py verify <PLAN>`.
   - if phase ≥ 4 and a lock exists: `lock_tests.py verify`.
   - `snapshot.py take --label resume<K>` and compare its state id with `state_id`.
4. **Tree changed** (state id differs) ⇒ refuse to continue automatically. Show
   `snapshot.py diff --from <snapshot_label> --to resume<K>` (file list only) and offer:
   (a) the changes are mine → accept: record `resume<K>` as the new baseline, rerun `verify` for the phase, continue;
   (b) revert them, then resume again; (c) abort.
   A hash mismatch of SPEC/PLAN/locked manifest is never offered as "accept": it needs the explicit re-approval path
   (`specs.py approve` of a superseding doc / `lock_tests.py --relock --by-user`) or abort.
5. Environment: `envcheck`; fingerprint change vs `env.json` ⇒ cached verify results are not reused (`--no-reuse`).
6. All good ⇒ continue at `next_action`. A wave that was half-launched (agents in manifest without a finished status
   and files changed) ⇒ treat as unverified: snapshot, run `verify`, then decide per task; never rerun a task blindly.
