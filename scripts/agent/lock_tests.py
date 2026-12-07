#!/usr/bin/env python3
"""Lock the acceptance / contract tests after the RED phase and verify them later (deterministic, no LLM, fails closed).

  lock_tests.py lock   --files F... [--run-dir D]                      write <run>/locked-tests.json (path -> sha256) and seal it
  lock_tests.py lock   --files F... --relock --by-user --reason "..."  replace an existing lock; ONLY after the user explicitly approved it
  lock_tests.py verify [--run-dir D]                                   exit 0 only if the manifest, its seal and EVERY locked file are intact

Two independent layers (the hook is preventive, this is the integrity control that does not trust the hook):
  * every locked file's sha256 is in the manifest; a changed, deleted, renamed, replaced or symlinked file fails verification;
  * the manifest's own sha256 is sealed in ~/.claude/plans/approvals.json (outside the repo and outside the run dir), so replacing
    the manifest together with a test fails too. A missing manifest, seal or file is never a pass.
Limit (documented): a process that can write both the repo and ~/.claude/plans can still forge both; the guard hook denies that path
to implementers (see guard_agent_writes.py) and verification runs in the main session at each gate.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import specs  # noqa: E402

TEST_RX = re.compile(r"\.(?:it\.)?(?:test|spec)\.tsx?$")
MANIFEST = "locked-tests.json"


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def _seal_key(run_dir: Path) -> str:
    return f"locked:{run_dir.name}"


def _check_path(rel: str, repo: Path) -> str | None:
    if not isinstance(rel, str) or not rel or os.path.isabs(rel) or ".." in Path(rel).parts:
        return f"{rel!r}: must be a repo-relative path without '..'"
    if not TEST_RX.search(rel):
        return f"{rel}: not a test file (*.test.ts[x], *.it.test.ts)"
    f = repo / rel
    if f.is_symlink() or not f.is_file():
        return f"{rel}: missing, or a symlink / not a regular file"
    if f.stat().st_size == 0:
        return f"{rel}: empty"
    if not (Path(os.path.realpath(f)).is_relative_to(Path(os.path.realpath(repo)))):
        return f"{rel}: resolves outside the repo"
    return None


def lock(files: list[str], run_dir: Path, repo: Path = ROOT, approvals: Path = specs.APPROVALS, relock: bool = False,
         reason: str | None = None) -> dict:
    mpath = run_dir / MANIFEST
    if not files:
        raise ValueError("no files to lock")
    problems = [e for e in (_check_path(f, repo) for f in files) if e]
    if problems:
        raise ValueError("; ".join(problems))
    history = []
    if mpath.exists():
        if not (relock and reason):
            raise ValueError("a lock already exists: changing locked tests needs the user's explicit approval (--relock --by-user --reason)")
        history = json.loads(mpath.read_text()).get("history", [])
        history.append({"at": time.strftime("%Y-%m-%d"), "reason": reason})
    elif relock:
        raise ValueError("nothing to relock")
    man = {"version": 1, "created": time.strftime("%Y-%m-%d"), "history": history,
           "files": {f: {"sha256": _sha(repo / f)} for f in sorted(set(files))}}
    tmp = mpath.with_suffix(".tmp")
    tmp.write_text(json.dumps(man, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(tmp, mpath)
    specs.record(_seal_key(run_dir), {"sha256": _sha(mpath)}, approvals)
    return man


def verify(run_dir: Path, repo: Path = ROOT, approvals: Path = specs.APPROVALS) -> tuple[bool, list[str]]:
    mpath = run_dir / MANIFEST
    if not mpath.is_file():
        return False, [f"no lock manifest at {mpath}"]
    seal = specs.lookup(_seal_key(run_dir), approvals)
    if not seal:
        return False, ["no seal for the manifest (manifest not created by lock_tests.py, or the seal was removed)"]
    if _sha(mpath) != seal.get("sha256"):
        return False, ["manifest changed or replaced after it was sealed"]
    try:
        files = json.loads(mpath.read_text())["files"]
    except (ValueError, KeyError, TypeError):
        return False, ["manifest is unreadable"]
    bad = []
    for rel, rec in files.items():
        err = _check_path(rel, repo)
        if err:
            bad.append(f"{rel}: DELETED / REPLACED ({err.split(': ', 1)[-1]})")
        elif _sha(repo / rel) != rec.get("sha256"):
            bad.append(f"{rel}: MODIFIED (sha256 differs from the locked one)")
    return (not bad), (bad or [f"{len(files)} locked file(s) intact"])


def _run_dir(arg: str | None) -> Path:
    if arg:
        return Path(arg)
    import run as runmod
    cur = runmod.current_run()
    if not cur:
        raise SystemExit("no run dir: pass --run-dir or create a run (scripts/agent/run.py new)")
    return Path(cur["run_dir"])


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    lk = sub.add_parser("lock")
    lk.add_argument("--files", nargs="+", required=True)
    lk.add_argument("--run-dir")
    lk.add_argument("--relock", action="store_true")
    lk.add_argument("--by-user", action="store_true")
    lk.add_argument("--reason")
    vf = sub.add_parser("verify")
    vf.add_argument("--run-dir")
    a = ap.parse_args()
    rd = _run_dir(a.run_dir)
    try:
        if a.cmd == "lock":
            if a.relock and not a.by_user:
                raise ValueError("--relock requires --by-user (explicit user approval)")
            man = lock(a.files, rd, relock=a.relock, reason=a.reason)
            print(f"locked {len(man['files'])} test file(s); seal recorded")
            return 0
        ok, lines = verify(rd)
        for l in lines:
            print(("OK: " if ok else "FAIL: ") + l)
        return 0 if ok else 1
    except ValueError as e:
        print("ERROR:", e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
