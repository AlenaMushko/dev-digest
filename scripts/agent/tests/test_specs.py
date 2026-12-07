"""Tests for scripts/agent/specs.py and run.py --feature-dir (run: python3 -m pytest scripts/agent/tests -q)."""
import argparse
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import run as runmod  # noqa: E402
import specs  # noqa: E402

HEADER = "# Spec: demo\nSpec ID: {id}\nParent: none\nCreated: 2026-12-07\nStatus: {status}\nSupersedes: none\n"


def mk(repo, rel, id_, status="draft", body=""):
    f = repo / rel / "spec" / "SPEC.md"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(HEADER.format(id=id_, status=status) + body)
    return f


@pytest.fixture()
def repo(tmp_path):
    return tmp_path / "repo"


# ------------------------------------------------------------------ ids and layout
def test_next_ids_are_global_across_scopes_and_nesting(repo):
    assert specs.next_dir(repo, "a") == "specs/F001-a"
    mk(repo, "specs/F001-a", "F001")
    mk(repo, "client/specs/F002-b", "F002")
    assert specs.next_dir(repo, "c") == "specs/F003-c"
    assert specs.next_dir(repo, "c", "server") == "server/specs/F003-c"
    assert specs.next_dir(repo, "api", parent="specs/F001-a") == "specs/F001-a/F001-01-api"
    mk(repo, "specs/F001-a/F001-01-api", "F001-01")
    assert specs.next_dir(repo, "ui", parent="specs/F001-a") == "specs/F001-a/F001-02-ui"


@pytest.mark.parametrize("slug,scope,parent", [("Bad", "root", None), ("a b", "root", None), ("a", "nope", None),
                                               ("a", "root", "specs/F001-a/F001-01-b"), ("a", "root", "specs/legacy")])
def test_next_rejects_bad_input(repo, slug, scope, parent):
    with pytest.raises(ValueError):
        specs.next_dir(repo, slug, scope, parent)


@pytest.mark.parametrize("rel,ok", [("specs/F001-a", True), ("client/specs/F012-x-y/F012-03-z", True), ("specs/F001-a/F001-01-b/F001-01-c", False),
                                    ("specs/m1-old", False), ("specs/F1-a", False), ("docs/specs/F001-a", False), ("specs/F001-a/../x", False),
                                    ("specs/F001-A", False), (None, False), ("", False)])
def test_valid_feature_dir(rel, ok):
    assert specs.valid_feature_dir(rel) is ok


def test_lint(repo):
    mk(repo, "specs/F001-a", "F001")
    (repo / "client/specs/m1-old").mkdir(parents=True)  # legacy: info only
    errs, info = specs.lint(repo)
    assert errs == [] and any("m1-old" in i for i in info)
    mk(repo, "specs/F002-b", "F009")
    (repo / "specs/F003-c").mkdir()
    bad = mk(repo, "specs/F004-d", "F004", status="done")
    bad.write_text(bad.read_text().replace("2026-12-07", "yesterday"))
    errs, _ = specs.lint(repo)
    joined = "\n".join(errs)
    assert "F002-b" in joined and "F003-c" in joined and "Status" in joined and "Created" in joined


def test_lint_parent_with_sub_features_needs_no_umbrella(repo):
    mk(repo, "specs/F001-a/F001-01-b", "F001-01")
    assert specs.lint(repo)[0] == []


# ------------------------------------------------------------------ approval integrity (fail closed)
@pytest.fixture()
def appr(tmp_path):
    return tmp_path / "approvals.json"


def test_approve_then_verify_then_tamper(repo, appr):
    f = mk(repo, "specs/F001-a", "F001", body="## Open questions\nn/a — none\n")
    assert specs.verify(f, repo, appr)[0] is False  # no record yet
    specs.approve(f, repo, appr)
    assert "Status: approved" in f.read_text()
    assert specs.verify(f, repo, appr)[0] is True
    f.write_text(f.read_text() + "\nsneaky extra requirement\n")
    ok, msg = specs.verify(f, repo, appr)
    assert not ok and "sha256 mismatch" in msg
    f.unlink()
    assert specs.verify(f, repo, appr)[0] is False  # deleted approved spec is a FAIL, never a pass


def test_verify_fails_closed_on_every_odd_state(repo, appr, tmp_path):
    f = mk(repo, "specs/F001-a", "F001")
    specs.approve(f, repo, appr)
    appr.write_text("not json")
    assert specs.verify(f, repo, appr)[0] is False
    assert specs.verify(tmp_path / "elsewhere" / "SPEC.md", repo, appr)[0] is False
    f.write_text(HEADER.format(id="F001", status="draft"))
    appr.write_text(json.dumps({"specs/F001-a/spec/SPEC.md": {"sha256": specs._sha(f)}}))
    assert specs.verify(f, repo, appr)[0] is False  # record matches but the spec is not marked approved


def test_approve_refuses_open_questions_and_non_draft(repo, appr):
    f = mk(repo, "specs/F001-a", "F001", body="## Open questions\n1. who decides?\n")
    with pytest.raises(ValueError, match="Open questions"):
        specs.approve(f, repo, appr)
    g = mk(repo, "specs/F002-b", "F002", status="approved")
    with pytest.raises(ValueError, match="draft"):
        specs.approve(g, repo, appr)
    assert not appr.exists()


# ------------------------------------------------------------------ run.py --feature-dir
def _ns(**kw):
    base = dict(feature="demo", plan=None, rule=None, feature_dir=None)
    base.update(kw)
    return argparse.Namespace(**base)


@pytest.fixture()
def fake_env(tmp_path, monkeypatch):
    monkeypatch.setattr(runmod, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(runmod, "POINTER", tmp_path / "ptr" / "CURRENT.json")
    monkeypatch.setattr(runmod.envcheck, "resolve", lambda: {"ok": True, "resolved": {}, "env_fingerprint": "f" * 16, "problems": [], "warnings": []})
    return tmp_path


def test_run_new_binds_feature_dir(fake_env):
    assert runmod.cmd_new(_ns(feature_dir="specs/F001-a/F001-01-b")) == 0
    ptr = json.loads(runmod.POINTER.read_text())
    assert ptr["feature_dir"] == "specs/F001-a/F001-01-b"
    assert "specs/F001-a/F001-01-b/spec/SPEC.md" in (Path(ptr["run_dir"]) / "brief.md").read_text()


@pytest.mark.parametrize("bad", ["../x", "specs/legacy", "/abs/specs/F001-a", "specs/F001-a/../../server"])
def test_run_new_rejects_bad_feature_dir_and_leaves_pointer_alone(fake_env, bad):
    assert runmod.cmd_new(_ns(feature_dir=bad)) == 1
    assert not runmod.POINTER.exists()


def test_run_new_without_feature_dir_binds_nothing(fake_env):
    assert runmod.cmd_new(_ns()) == 0
    assert json.loads(runmod.POINTER.read_text())["feature_dir"] is None
