"""Tests for scripts/agent/evidence.py and its two consumers in pr-self-review (reuse must never create a PASS)."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parents[1]
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / ".claude" / "skills" / "pr-self-review" / "scripts"))
import checks_core as core  # noqa: E402
import evidence as ev  # noqa: E402
import route_skills as rs  # noqa: E402
import run_checks as rc  # noqa: E402
import verify  # noqa: E402

STATE = {"tree": "t" * 40, "env_fingerprint": "e" * 16, "env_ok": True, "uncertain": [], "state_id": "ttt.rrr.eee"}


def store(rd, status="PASS", state=STATE, check="typecheck", pkg="server", extra=None):
    cmd = core.command(check, pkg, ROOT)
    if not cmd:
        pytest.skip("toolchain not installed")
    (rd / "checks").mkdir(parents=True, exist_ok=True)
    entry = {"check": check, "package": pkg, "status": status, **(extra or {})}
    (rd / "checks" / "index.json").write_text(json.dumps({verify._key(state["tree"], state["env_fingerprint"], check, pkg, cmd[0]): entry}))


@pytest.fixture()
def rd(tmp_path):
    return tmp_path


def got(rd, state=STATE, **kw):
    return ev.reusable_check(ROOT, kw.get("check", "typecheck"), kw.get("pkg", "server"), run_dir=rd, state=state)


# ------------------------------------------------------------------ runner results
def test_same_state_and_command_is_reused(rd):
    store(rd)
    assert got(rd)["status"] == "PASS"
    store(rd, "FAIL")
    assert got(rd)["status"] == "FAIL"


@pytest.mark.parametrize("mut", [{"tree": "x" * 40}, {"env_fingerprint": "f" * 16}])
def test_any_changed_input_invalidates(rd, mut):
    store(rd)
    assert got(rd, state={**STATE, **mut}) is None


@pytest.mark.parametrize("st", ["SKIPPED", "BLOCKED_ENV", "ERROR", "INCOMPLETE", ""])
def test_only_pass_and_fail_are_reusable(rd, st):
    store(rd, st)
    assert got(rd) is None


def test_uncertain_or_unsound_state_never_reuses(rd):
    store(rd)
    assert got(rd, state={**STATE, "uncertain": ["nested_repo:x/"]}) is None
    assert got(rd, state={**STATE, "env_ok": False}) is None


def test_other_package_check_or_missing_index(rd):
    store(rd)
    assert got(rd, pkg="client") is None
    assert got(rd, check="unit") is None
    (rd / "checks" / "index.json").unlink()
    assert got(rd) is None
    assert ev.reusable_check(ROOT, "typecheck", "server", run_dir=rd / "nope", state=STATE) is None


# ------------------------------------------------------------------ architecture-reviewer verdict
def marker(rd, **kw):
    (rd / "checks").mkdir(parents=True, exist_ok=True)
    rec = {"state_id": STATE["state_id"], "verdict": "PASS", "mode": "diff", "files": ["server/a.ts"], **kw}
    (rd / "checks" / ev.ARCH_MARKER).write_text(json.dumps(rec))


def test_arch_verdict_reused_only_for_pass_on_the_same_state(rd):
    marker(rd)
    assert ev.arch_covered_files(ROOT, rd, STATE)[0] == {"server/a.ts"}
    marker(rd, verdict="PASS_WITH_WARNINGS")
    assert ev.arch_covered_files(ROOT, rd, STATE)[0] == {"server/a.ts"}
    for bad in ({"verdict": "BLOCK"}, {"state_id": "other"}, {"mode": "plan"}, {"verdict": "bogus"}):
        marker(rd, **bad)
        assert ev.arch_covered_files(ROOT, rd, STATE) == (set(), None), bad
    marker(rd)
    assert ev.arch_covered_files(ROOT, rd, {**STATE, "uncertain": ["x"]}) == (set(), None)
    (rd / "checks" / ev.ARCH_MARKER).write_text("not json")
    assert ev.arch_covered_files(ROOT, rd, STATE) == (set(), None)


def test_record_arch_from_manifest(rd, tmp_path):
    man = tmp_path / "m.json"
    man.write_text(json.dumps({"to_state": "s.t.u", "files": [{"path": "a.ts", "status": "M"}, {"path": "gone.ts", "status": "D"}]}))
    rec = ev.record_arch(man, "BLOCK", rd)
    assert rec["files"] == ["a.ts"] and rec["state_id"] == "s.t.u"
    assert ev.arch_covered_files(ROOT, rd, {**STATE, "state_id": "s.t.u"}) == (set(), None)  # BLOCK is never reused


def test_route_skills_drops_only_architecture_sources_for_covered_files():
    srcs = ["onion-architecture", "fastify-best-practices", "zod"]
    assert rs.drop_covered(srcs, "server/a.ts", {"server/a.ts"}) == ["fastify-best-practices", "zod"]
    assert rs.drop_covered(srcs, "server/b.ts", {"server/a.ts"}) == srcs
    assert rs.drop_covered(["frontend-architecture"], "c.tsx", {"c.tsx"}) == []


# ------------------------------------------------------------------ run_checks consumer
def test_run_tsc_uses_stored_pass_and_stored_fail_log_without_running_tsc(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("tsc must not run")
    monkeypatch.setattr(rc.subprocess, "run", boom)
    monkeypatch.setattr(rc, "reusable", lambda *a: {"status": "PASS"})
    assert rc.run_tsc(ROOT, "server", set()) == []
    log = tmp_path / "x.log"
    log.write_text("src/a.ts(3,4): error TS2322: Type 'x' is not assignable to type 'y'.\n")
    monkeypatch.setattr(rc, "reusable", lambda *a: {"status": "FAIL", "log": str(log)})
    out = rc.run_tsc(ROOT, "server", {"server/src/a.ts"})
    assert [f["severity"] for f in out] == ["CRITICAL"] and out[0]["line"] == 3
    assert "typecheck:server" in rc.REUSED


def test_run_tsc_runs_for_real_when_nothing_is_reusable(monkeypatch):
    called = []
    monkeypatch.setattr(rc, "reusable", lambda *a: None)
    monkeypatch.setattr(rc.subprocess, "run", lambda *a, **k: called.append(1) or subprocess.CompletedProcess(a[0], 0, "", ""))
    assert rc.run_tsc(ROOT, "server", set()) == [] and called
