#!/usr/bin/env python3
"""Spec layout, IDs and approval integrity for the SDD workflow (deterministic, no LLM).

Layout (one feature = one directory; sub-features nest ONE level below their parent):
  specs/F001-blast-radius/{spec/SPEC.md, plan/PLAN.md}                    cross-module (2+ modules)
  specs/F001-blast-radius/F001-01-backend/{spec/SPEC.md, plan/PLAN.md}   sub-feature
  <package>/specs/F002-slug/...                                           one module (server|client|reviewer-core|mcp|e2e)

  specs.py next --slug S [--scope root|<package>] [--parent DIR]   print the next free feature dir (does not create it)
  specs.py lint                                                     check headers/layout of every F### spec (exit 1 on errors)
  specs.py approve SPEC --by-user                                   draft -> approved + record sha256 (run ONLY after the user approved)
  specs.py verify SPEC                                              exit 0 only if approved AND sha256 matches the record (fail closed)

Approval records live OUTSIDE the repo (~/.claude/plans/approvals.json): an independent integrity control next to the write guard.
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

ROOT = Path(__file__).resolve().parents[2]
PACKAGES = ("server", "client", "reviewer-core", "mcp", "e2e")
FEATURE_DIR_RX = re.compile(
    r"^(?:specs|(?:server|client|reviewer-core|mcp|e2e)/specs)/F\d{3}-[a-z0-9][a-z0-9-]*(?:/F\d{3}-\d{2}-[a-z0-9][a-z0-9-]*)?$")
STATUS_LOCKED_RX = re.compile(r"(?mi)^Status:\s*(approved|implemented)\b")
STATUSES = {"draft", "approved", "implemented"}
APPROVALS = Path.home() / ".claude" / "plans" / "approvals.json"


def spec_rel(feature_dir: str) -> str:
    return f"{feature_dir}/spec/SPEC.md"


def plan_rel(feature_dir: str) -> str:
    return f"{feature_dir}/plan/PLAN.md"


def valid_feature_dir(rel) -> bool:
    return isinstance(rel, str) and bool(FEATURE_DIR_RX.match(rel)) and ".." not in rel.split("/")


def is_locked_text(head: str) -> bool:
    """True when the document header says approved/implemented (such a spec is immutable for agents)."""
    return bool(STATUS_LOCKED_RX.search(head[:4096]))


def _roots(repo: Path) -> list[Path]:
    return [repo / "specs"] + [repo / p / "specs" for p in PACKAGES]


def next_dir(repo: Path, slug: str, scope: str = "root", parent: str | None = None) -> str:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
        raise ValueError("slug must be lowercase kebab-case")
    if parent:
        if not valid_feature_dir(parent) or re.search(r"/F\d{3}-\d{2}-", parent):
            raise ValueError("parent must be a top-level feature dir (sub-features nest one level only)")
        pid = re.match(r".*/(F\d{3})-", parent)[1]
        used = [int(m[1]) for c in (repo / parent).glob("F*") if (m := re.match(rf"{pid}-(\d{{2}})-", c.name))]
        return f"{parent}/{pid}-{max(used, default=0) + 1:02d}-{slug}"
    if scope != "root" and scope not in PACKAGES:
        raise ValueError(f"scope must be root or one of {PACKAGES}")
    used = [int(m[1]) for r in _roots(repo) if r.is_dir() for c in r.iterdir() if (m := re.match(r"F(\d{3})-", c.name))]
    base = "specs" if scope == "root" else f"{scope}/specs"
    return f"{base}/F{max(used, default=0) + 1:03d}-{slug}"


def _header(text: str) -> dict[str, str]:
    out = {}
    for line in text.splitlines()[:15]:
        m = re.match(r"^(Spec ID|Parent|Created|Status|Supersedes):\s*(.*)$", line)
        if m:
            out[m[1]] = m[2].strip()
    return out


def lint(repo: Path = ROOT) -> tuple[list[str], list[str]]:
    errors, info = [], []
    for root in _roots(repo):
        if not root.is_dir():
            continue
        for d in sorted(p for p in root.iterdir() if p.is_dir()):
            rel = d.relative_to(repo).as_posix()
            if not re.match(r"F\d{3}-", d.name):
                info.append(f"legacy (not checked): {rel}")
                continue
            dirs = [(rel, d)] + [(c.relative_to(repo).as_posix(), c) for c in sorted(d.glob("F*")) if c.is_dir()]
            for r, p in dirs:
                if not valid_feature_dir(r):
                    errors.append(f"{r}: directory name does not match the layout")
                    continue
                f = p / "spec" / "SPEC.md"
                if not f.is_file():
                    if p is d and any(c.is_dir() for c in d.glob("F*")):
                        continue  # a parent with sub-features may have no umbrella spec
                    errors.append(f"{r}: missing spec/SPEC.md")
                    continue
                h = _header(f.read_text(encoding="utf-8", errors="replace"))
                want = re.findall(r"(F\d{3}(?:-\d{2})?)-[a-z0-9]", r)[-1]
                if h.get("Spec ID") != want:
                    errors.append(f"{r}/spec/SPEC.md: 'Spec ID' must be {want}, got {h.get('Spec ID')!r}")
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", h.get("Created", "")):
                    errors.append(f"{r}/spec/SPEC.md: 'Created' must be YYYY-MM-DD")
                if h.get("Status") not in STATUSES:
                    errors.append(f"{r}/spec/SPEC.md: 'Status' must be one of {sorted(STATUSES)}")
    return errors, info


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _spec_key(spec: Path, repo: Path) -> str:
    rel = Path(os.path.realpath(spec)).relative_to(Path(os.path.realpath(repo))).as_posix()
    feature_dir = rel[: -len("/spec/SPEC.md")] if rel.endswith("/spec/SPEC.md") else ""
    if not valid_feature_dir(feature_dir):
        raise ValueError(f"not a spec in the F### layout: {rel}")
    return rel


def _load(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def approve(spec: Path, repo: Path = ROOT, approvals: Path = APPROVALS) -> str:
    key = _spec_key(spec, repo)
    text = spec.read_text(encoding="utf-8")
    h = _header(text)
    if h.get("Status") != "draft":
        raise ValueError(f"Status must be 'draft' to approve (got {h.get('Status')!r}); a changed approved spec needs a new spec")
    m = re.search(r"(?ms)^## Open questions\s*\n(.*?)(?=^## |\Z)", text)
    if m and re.search(r"(?m)^\s*\d+\.", m[1]):
        raise ValueError("Open questions are not empty: resolve them before approving")
    text = re.sub(r"(?m)^Status:.*$", "Status: approved", text, count=1)
    spec.write_text(text, encoding="utf-8")
    data = _load(approvals)
    data[key] = {"sha256": _sha(spec), "approved_at": time.strftime("%Y-%m-%d")}
    approvals.parent.mkdir(parents=True, exist_ok=True)
    tmp = approvals.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, approvals)
    return data[key]["sha256"]


def verify(spec: Path, repo: Path = ROOT, approvals: Path = APPROVALS) -> tuple[bool, str]:
    """Fail closed: a missing record, a missing file, an unapproved status or any byte change is NOT ok."""
    try:
        key = _spec_key(spec, repo)
        rec = _load(approvals).get(key)
        if not rec:
            return False, f"no approval record for {key}"
        if not spec.is_file():
            return False, f"{key} is missing (approved spec deleted or moved)"
        if not is_locked_text(spec.read_text(encoding="utf-8", errors="replace")):
            return False, f"{key} is not marked approved/implemented"
        if _sha(spec) != rec["sha256"]:
            return False, f"{key} changed after approval (sha256 mismatch): needs explicit re-approval or a superseding spec"
        return True, f"{key} matches the approval of {rec.get('approved_at')}"
    except (ValueError, OSError, KeyError) as e:
        return False, str(e)


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    n = sub.add_parser("next")
    n.add_argument("--slug", required=True)
    n.add_argument("--scope", default="root")
    n.add_argument("--parent")
    sub.add_parser("lint")
    a1 = sub.add_parser("approve")
    a1.add_argument("spec")
    a1.add_argument("--by-user", action="store_true", required=True)
    v = sub.add_parser("verify")
    v.add_argument("spec")
    a = ap.parse_args()
    try:
        if a.cmd == "next":
            print(next_dir(ROOT, a.slug, a.scope, a.parent))
        elif a.cmd == "lint":
            errs, info = lint()
            for i in info:
                print("info:", i)
            for e in errs:
                print("ERROR:", e)
            print("specs lint:", "OK" if not errs else f"{len(errs)} error(s)")
            return 1 if errs else 0
        elif a.cmd == "approve":
            print("approved, sha256", approve(Path(a.spec).resolve()))
        else:
            ok, msg = verify(Path(a.spec).resolve())
            print(("OK: " if ok else "FAIL: ") + msg)
            return 0 if ok else 1
    except ValueError as e:
        print("ERROR:", e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
