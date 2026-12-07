#!/usr/bin/env python3
"""Reuse of verification evidence across agents and gates (deterministic, no LLM, fail safe).

One evidence store: the runner's results in <run>/checks/ (verify.py) bound to a STATE (git tree + raw file bytes + toolchain/lockfiles
fingerprint) and to the exact command. Consumers ask `reusable_check(...)`; any doubt (no run, no result, other state, `uncertain`
state, environment not OK, SKIPPED/BLOCKED/ERROR result, command not resolvable) returns None and the caller simply runs the check
itself. Reuse can therefore never turn a missing or stale result into a PASS.

  evidence.py record-arch --manifest <snapshots/A..B.manifest.json> --verdict PASS|PASS_WITH_WARNINGS|BLOCK [--run-dir D]
      remember the verdict of an architecture-reviewer run (diff mode) for the state in the manifest, so pr-self-review does not
      review the same files against the same onion / frontend-architecture rules again. Only PASS* verdicts are ever reused.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import checks_core as core  # noqa: E402
import run as runmod  # noqa: E402
import snapshot  # noqa: E402
import verify  # noqa: E402

ARCH_MARKER = "arch-review.json"
REUSABLE_VERDICTS = ("PASS", "PASS_WITH_WARNINGS")  # a BLOCK verdict is never reused: the gate must see its CRITICALs again
_STATE: dict = {}


def _run_dir() -> Path | None:
    cur = runmod.current_run()
    return Path(cur["run_dir"]) if cur else None


def current_state(root: Path, run_dir: Path) -> dict:
    k = (str(root), str(run_dir))
    if k not in _STATE:
        _STATE[k] = snapshot.take(root, run_dir, "evidence-probe")
    return _STATE[k]


def _state_ok(snap: dict | None) -> bool:
    return bool(snap) and not snap.get("uncertain") and snap.get("env_ok", False)


def reusable_check(root: Path, check: str, pkg: str | None, run_dir: Path | None = None, state: dict | None = None) -> dict | None:
    """The runner's recorded result for (check, package) on the CURRENT state with the CURRENT command, or None."""
    try:
        rd = run_dir or _run_dir()
        if rd is None or not (rd / "checks" / "index.json").is_file():
            return None
        snap = state or current_state(root, rd)
        if not _state_ok(snap):
            return None
        cmd = core.command(check, pkg, root)
        if not cmd:
            return None
        hit = json.loads((rd / "checks" / "index.json").read_text()).get(verify._key(snap["tree"], snap["env_fingerprint"], check, pkg, cmd[0]))
        return hit if isinstance(hit, dict) and hit.get("status") in ("PASS", "FAIL") else None
    except Exception:  # noqa: BLE001  (evidence is an optimisation: any failure means "run it yourself")
        return None


def arch_covered_files(root: Path, run_dir: Path | None = None, state: dict | None = None) -> tuple[set[str], dict | None]:
    """(files already reviewed by architecture-reviewer on THIS state with a PASS* verdict, marker) or (empty set, None)."""
    try:
        rd = run_dir or _run_dir()
        if rd is None or not (rd / "checks" / ARCH_MARKER).is_file():
            return set(), None
        marker = json.loads((rd / "checks" / ARCH_MARKER).read_text())
        if marker.get("verdict") not in REUSABLE_VERDICTS or marker.get("mode", "diff") != "diff":
            return set(), None
        snap = state or current_state(root, rd)
        if not _state_ok(snap) or snap.get("state_id") != marker.get("state_id"):
            return set(), None
        return set(marker.get("files", [])), marker
    except Exception:  # noqa: BLE001
        return set(), None


def record_arch(manifest: Path, verdict: str, run_dir: Path) -> dict:
    man = json.loads(manifest.read_text())
    rec = {"state_id": man["to_state"], "verdict": verdict, "mode": "diff",
           "files": sorted(f["path"] for f in man["files"] if f["status"] != "D")}
    (run_dir / "checks").mkdir(parents=True, exist_ok=True)
    (run_dir / "checks" / ARCH_MARKER).write_text(json.dumps(rec, indent=2) + "\n")
    return rec


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("record-arch")
    r.add_argument("--manifest", required=True)
    r.add_argument("--verdict", required=True, choices=["PASS", "PASS_WITH_WARNINGS", "BLOCK"])
    r.add_argument("--run-dir")
    a = ap.parse_args()
    rd = Path(a.run_dir) if a.run_dir else _run_dir()
    if rd is None:
        print("no run dir: pass --run-dir or create a run", file=sys.stderr)
        return 1
    rec = record_arch(Path(a.manifest), a.verdict, rd)
    print(f"recorded {rec['verdict']} for {rec['state_id']} ({len(rec['files'])} file(s))" +
          ("" if rec["verdict"] in REUSABLE_VERDICTS else " — not reusable"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
