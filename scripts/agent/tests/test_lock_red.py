"""Tests for scripts/agent/lock_tests.py and the classifier of scripts/agent/red_check.py."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import lock_tests as lt  # noqa: E402
import red_check as rc  # noqa: E402


@pytest.fixture()
def w(tmp_path):
    repo, run, appr = tmp_path / "repo", tmp_path / "plans" / "feat" / "runs" / "20261207-000000-aaaa", tmp_path / "approvals.json"
    (repo / "server/test").mkdir(parents=True)
    run.mkdir(parents=True)
    for n in ("a", "b"):
        (repo / f"server/test/{n}.test.ts").write_text(f"it('AC-1 {n}', () => {{}})\n")
    return {"repo": repo, "run": run, "appr": appr, "files": ["server/test/a.test.ts", "server/test/b.test.ts"]}


def locked(w):
    return lt.lock(w["files"], w["run"], w["repo"], w["appr"])


# ------------------------------------------------------------------ lock / verify
def test_lock_then_verify_ok(w):
    locked(w)
    ok, lines = lt.verify(w["run"], w["repo"], w["appr"])
    assert ok and "2 locked" in lines[0]


@pytest.mark.parametrize("attack", ["modify", "delete", "rename", "symlink", "replace_with_empty"])
def test_any_change_to_a_locked_test_fails(w, attack):
    locked(w)
    f = w["repo"] / "server/test/a.test.ts"
    if attack == "modify":
        f.write_text(f.read_text() + "// weakened\n")
    elif attack == "delete":
        f.unlink()
    elif attack == "rename":
        f.rename(f.with_name("c.test.ts"))
    elif attack == "symlink":
        f.unlink()
        f.symlink_to(w["repo"] / "server/test/b.test.ts")
    else:
        f.write_text("")
    ok, lines = lt.verify(w["run"], w["repo"], w["appr"])
    assert not ok and "a.test.ts" in " ".join(lines)


def test_manifest_tampering_is_caught_by_the_seal(w):
    locked(w)
    m = w["run"] / lt.MANIFEST
    f = w["repo"] / "server/test/a.test.ts"
    f.write_text("it('weakened', () => {})\n")
    man = json.loads(m.read_text())
    man["files"]["server/test/a.test.ts"]["sha256"] = lt._sha(f)  # forge the manifest to match the weakened test
    m.write_text(json.dumps(man, indent=2, sort_keys=True) + "\n")
    ok, lines = lt.verify(w["run"], w["repo"], w["appr"])
    assert not ok and "sealed" in lines[0]


def test_missing_manifest_or_seal_is_never_a_pass(w):
    assert lt.verify(w["run"], w["repo"], w["appr"])[0] is False
    locked(w)
    w["appr"].unlink()
    assert lt.verify(w["run"], w["repo"], w["appr"])[0] is False
    (w["run"] / lt.MANIFEST).unlink()
    assert lt.verify(w["run"], w["repo"], w["appr"])[0] is False


def test_lock_refuses_bad_input_and_silent_overwrite(w):
    for bad in (["../x.test.ts"], ["/abs/a.test.ts"], ["server/test/nope.test.ts"], ["server/test/a.ts"], []):
        with pytest.raises(ValueError):
            lt.lock(bad, w["run"], w["repo"], w["appr"])
    (w["repo"] / "server/test/e.test.ts").write_text("")
    with pytest.raises(ValueError, match="empty"):
        lt.lock(["server/test/e.test.ts"], w["run"], w["repo"], w["appr"])
    locked(w)
    with pytest.raises(ValueError, match="explicit approval"):
        locked(w)  # no silent overwrite
    (w["run"] / "x").mkdir()
    with pytest.raises(ValueError, match="nothing to relock"):
        lt.lock(w["files"], w["run"] / "x", w["repo"], w["appr"], relock=True, reason="r")


def test_relock_with_reason_keeps_history_and_reseals(w):
    locked(w)
    (w["repo"] / "server/test/a.test.ts").write_text("it('AC-1 a v2', () => {})\n")
    assert lt.verify(w["run"], w["repo"], w["appr"])[0] is False
    man = lt.lock(w["files"], w["run"], w["repo"], w["appr"], relock=True, reason="user approved spec change F001/AC-1")
    assert man["history"][-1]["reason"].startswith("user approved")
    assert lt.verify(w["run"], w["repo"], w["appr"])[0] is True


# ------------------------------------------------------------------ red classifier
def res(*assertions, status="failed", message=""):
    return {"testResults": [{"name": "/r/server/test/a.test.ts", "status": status, "message": message,
                             "assertionResults": [{"fullName": n, "status": s, "failureMessages": fm} for n, s, fm in assertions]}]}


def st(data, **kw):
    return [i["status"] for i in rc.classify(data, **kw)]


def test_assertion_and_not_implemented_are_the_right_reason():
    d = res(("AC-1 x", "failed", ["AssertionError: expected 1 to be 2"]), ("AC-2 y", "failed", ["Error: NOT_IMPLEMENTED"]))
    assert st(d) == ["red_ok", "red_ok"]


@pytest.mark.parametrize("msg", ["TypeError: foo is not a function", "ReferenceError: x is not defined", "Error: Cannot find module './x'",
                                 "Error: Test timed out in 5000ms"])
def test_other_failures_are_the_wrong_reason(msg):
    assert st(res(("AC-1 x", "failed", [msg]))) == ["wrong_reason"]


def test_suite_level_failure_is_the_wrong_reason():
    d = res(status="failed", message="Failed to resolve import \"./missing\"")
    assert st(d) == ["wrong_reason"]


def test_green_skipped_and_untagged():
    assert st(res(("AC-1 x", "passed", []))) == ["green"]
    assert st(res(("AC-1 x", "passed", [])), allow_green={"AC-1 x"}) == ["red_ok"]
    assert st(res(("AC-1 x", "skipped", []))) == ["wrong_reason"]
    assert st(res(("does the thing", "failed", ["AssertionError: x"]))) == ["untagged"]


def test_group_by_package_and_reject_outside_files():
    assert rc.group(["server/a.test.ts", "client/b.test.tsx", "server/c.it.test.ts"]) == {
        "server": ["server/a.test.ts", "server/c.it.test.ts"], "client": ["client/b.test.tsx"]}
    with pytest.raises(ValueError):
        rc.group(["docs/a.test.ts"])


# ------------------------------------------------------------------ the central runner's `locked` check
def test_runner_locked_entry_is_fail_closed(w):
    import verify
    assert verify.locked_entry(w["run"], w["repo"], w["appr"])["status"] == "FAIL"  # nothing locked yet: never a pass
    locked(w)
    e = verify.locked_entry(w["run"], w["repo"], w["appr"])
    assert e["status"] == "PASS" and e["reused"] is False
    (w["repo"] / "server/test/a.test.ts").write_text("weakened\n")
    e = verify.locked_entry(w["run"], w["repo"], w["appr"])
    assert e["status"] == "FAIL" and "MODIFIED" in e["reason"]


def test_acceptance_catalog_knows_the_locked_check():
    import acceptance
    assert acceptance.ev_cmd("locked", {"checks": [{"check": "locked", "package": None, "status": "PASS"}], "state_id": "s"})[0] == "PASS"
    assert acceptance.ev_cmd("locked", {"checks": [{"check": "locked", "package": None, "status": "FAIL"}], "state_id": "s"})[0] == "FAIL"
    assert acceptance.ev_cmd("locked", None)[0] == "SKIPPED"  # no runner result: never a pass
