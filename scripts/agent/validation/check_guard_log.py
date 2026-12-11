#!/usr/bin/env python3
"""Assert guard decisions in ~/.claude/agent-runs/guard.log (live regression of the write guard).

  check_guard_log.py <agent_id> deny:Write:.claude/zz.txt deny:Bash:/.claude allow:Write:PLAN.md ...

Each expectation is <verdict>:<tool>:<substring of the logged subject>. Exit 1 if one is missing/different. Confined agents log only
denials, so `allow` is meaningful for document writers (planner, spec-creator, reviewers) only.
"""
import json
import sys
from pathlib import Path

LOG = Path.home() / ".claude" / "agent-runs" / "guard.log"


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    agent_id, wants = argv[0], argv[1:]
    rows = []
    for line in LOG.read_text(encoding="utf-8").splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get("agent_id") == agent_id:
            rows.append(d)
    bad = 0
    for w in wants:
        verdict, tool, sub = w.split(":", 2)
        ok = any(r["verdict"] == verdict and r["tool"] == tool and sub in r["subject"] for r in rows)
        print(("PASS " if ok else "FAIL ") + w)
        bad += not ok
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
