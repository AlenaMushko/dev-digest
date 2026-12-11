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
    f = repo / rel / "spec.md"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(HEADER.format(id=id_, status=status) + body)
    return f


@pytest.fixture()
def repo(tmp_path):
    return tmp_path / "repo"


# ------------------------------------------------------------------ ids and layout
def test_next_allocates_slug_dirs_and_errors_if_taken(repo):
    assert specs.next_dir(repo, "a") == "specs/a"
    mk(repo, "specs/a", "a")
    with pytest.raises(ValueError, match="already exists"):
        specs.next_dir(repo, "a")
    assert specs.next_dir(repo, "c", "server") == "server/specs/c"
    assert specs.next_dir(repo, "api", parent="specs/a") == "specs/a/api"
    mk(repo, "specs/a/api", "api")
    with pytest.raises(ValueError, match="already exists"):
        specs.next_dir(repo, "api", parent="specs/a")
    assert specs.next_dir(repo, "ui", parent="specs/a") == "specs/a/ui"


@pytest.mark.parametrize("slug,scope,parent", [("Bad", "root", None), ("a b", "root", None), ("a", "nope", None),
                                               ("a", "root", "specs/a/b"), ("a", "root", "docs/specs/a"),
                                               ("spec", "root", None), ("F001-x", "root", None)])
def test_next_rejects_bad_input(repo, slug, scope, parent):
    with pytest.raises(ValueError):
        specs.next_dir(repo, slug, scope, parent)


@pytest.mark.parametrize("rel,ok", [("specs/a", True), ("client/specs/x-y/z", True), ("specs/a/b/c", False), ("specs/m1-old", True), ("specs/a/b", True),
                                    ("specs/a/spec", False), ("specs/plan", False), ("server/specs/a-b", True), ("docs/specs/a", False),
                                    ("specs/a/../x", False), ("specs/A", False), ("specs/F001-a", False), ("specs", False), (None, False), ("", False)])
def test_valid_feature_dir(rel, ok):
    assert specs.valid_feature_dir(rel) is ok


def test_lint(repo):
    mk(repo, "specs/a", "a")
    (repo / "client/specs/m1-old").mkdir(parents=True)  # no spec.md: info only
    errs, info = specs.lint(repo)
    assert errs == [] and any("m1-old" in i for i in info)
    mk(repo, "specs/b", "other-id")
    (repo / "specs/c").mkdir()
    (repo / "specs/c/spec.md").write_text("no header")
    bad = mk(repo, "specs/d", "d", status="done")
    bad.write_text(bad.read_text().replace("2026-12-07", "yesterday"))
    joined = "\n".join(specs.lint(repo)[0])
    assert "specs/b/spec.md: 'Spec ID' must be b" in joined and "specs/c/spec.md" in joined and "Status" in joined and "Created" in joined


def test_lint_parent_with_sub_features_needs_no_umbrella(repo):
    mk(repo, "specs/a/b", "b")
    assert specs.lint(repo)[0] == []


def test_lint_plan_header_checks_and_case_sensitive_names(repo):
    mk(repo, "specs/a", "a")
    (repo / "specs/a/plan.md").write_text("# Plan\nPlan for: a\nSpec: specs/other/spec.md\nCreated: 2026-12-07\nStatus: draft\n")
    assert "specs/a/plan.md: 'Spec' must be specs/a/spec.md" in "\n".join(specs.lint(repo)[0])
    (repo / "specs/m1").mkdir()
    (repo / "specs/m1/SPEC.md").write_text("old flat spec")  # SPEC.md is not spec.md, even on a case-insensitive filesystem
    assert any("specs/m1" in i for i in specs.lint(repo)[1])


def test_sealed_legacy_ids_are_accepted_only_for_migrated_dirs(repo):
    mk(repo, "specs/project-context", "F002")
    plan = repo / "specs/project-context/plan.md"
    plan.write_text("# Plan\nPlan for: F002\nSpec: specs/F002-project-context/spec/SPEC.md\nCreated: 2026-12-07\nStatus: draft\n")
    assert specs.lint(repo)[0] == []
    mk(repo, "specs/other", "F002")
    assert any("specs/other/spec.md" in e for e in specs.lint(repo)[0])


def test_spec_and_plan_rel():
    assert specs.spec_rel("specs/a") == "specs/a/spec.md" and specs.plan_rel("specs/a/b") == "specs/a/b/plan.md"


# ------------------------------------------------------------------ approval integrity (fail closed)
@pytest.fixture()
def appr(tmp_path):
    return tmp_path / "approvals.json"


def test_approve_then_verify_then_tamper(repo, appr):
    f = mk(repo, "specs/a", "a", body="## Open questions\nn/a — none\n")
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
    f = mk(repo, "specs/a", "a")
    specs.approve(f, repo, appr)
    appr.write_text("not json")
    assert specs.verify(f, repo, appr)[0] is False
    assert specs.verify(tmp_path / "elsewhere" / "spec.md", repo, appr)[0] is False
    f.write_text(HEADER.format(id="a", status="draft"))
    appr.write_text(json.dumps({"specs/a/spec.md": {"sha256": specs._sha(f)}}))
    assert specs.verify(f, repo, appr)[0] is False  # record matches but the spec is not marked approved


def test_approve_refuses_open_questions_and_non_draft(repo, appr):
    f = mk(repo, "specs/a", "a", body="## Open questions\n1. who decides?\n")
    with pytest.raises(ValueError, match="Open questions"):
        specs.approve(f, repo, appr)
    g = mk(repo, "specs/b", "b", status="approved")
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
    assert runmod.cmd_new(_ns(feature_dir="specs/a/b")) == 0
    ptr = json.loads(runmod.POINTER.read_text())
    assert ptr["feature_dir"] == "specs/a/b"
    assert "specs/a/b/spec.md" in (Path(ptr["run_dir"]) / "brief.md").read_text()


@pytest.mark.parametrize("bad", ["../x", "docs/specs/legacy", "/abs/specs/F001-a", "specs/F001-a/../../server"])
def test_run_new_rejects_bad_feature_dir_and_leaves_pointer_alone(fake_env, bad):
    assert runmod.cmd_new(_ns(feature_dir=bad)) == 1
    assert not runmod.POINTER.exists()


def test_run_new_without_feature_dir_binds_nothing(fake_env):
    assert runmod.cmd_new(_ns()) == 0
    assert json.loads(runmod.POINTER.read_text())["feature_dir"] is None


# ------------------------------------------------------------------ plan gate, migration of approval records
def test_approve_verify_with_plan_gate(repo, tmp_path):
    appr = tmp_path / "appr.json"
    f = mk(repo, "specs/a", "a")
    plan = repo / "specs/a/plan.md"
    plan.write_text("# Plan\nPlan for: a\nSpec: specs/a/spec.md\nCreated: 2026-12-07\nStatus: draft\n")
    with pytest.raises(ValueError, match="plan can be approved only while its spec"):
        specs.approve(plan, repo, appr)
    specs.approve(f, repo, appr)
    specs.approve(plan, repo, appr)
    assert specs.verify(plan, repo, appr)[0] is True
    f.write_text(f.read_text() + "x")
    assert specs.verify(f, repo, appr)[0] is False


def test_doc_key_rejects_wrong_names(repo):
    for rel in ("specs/a/SPEC.md", "specs/a/spec/SPEC.md", "specs/a/b/c/spec.md", "docs/specs/a/spec.md"):
        f = repo / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("x")
        with pytest.raises(ValueError):
            specs.doc_key(f, repo)


def test_migrate_records_requires_unchanged_bytes_and_is_all_or_nothing(repo, tmp_path):
    appr = tmp_path / "appr.json"
    f = mk(repo, "specs/a", "a")
    g = mk(repo, "specs/b", "b")
    specs.approve(f, repo, appr)
    specs.approve(g, repo, appr)
    before = appr.read_text()
    new_f, new_g = repo / "specs/x/spec.md", repo / "specs/y/spec.md"
    for src, dst in ((f, new_f), (g, new_g)):
        dst.parent.mkdir(parents=True)
        src.rename(dst)
    new_g.write_text(new_g.read_text() + "tampered")
    with pytest.raises(ValueError, match="bytes differ"):
        specs.migrate_records({"specs/a/spec.md": "specs/x/spec.md", "specs/b/spec.md": "specs/y/spec.md"}, repo, appr)
    assert appr.read_text() == before  # nothing written
    specs.migrate_records({"specs/a/spec.md": "specs/x/spec.md"}, repo, appr)
    assert specs.verify(new_f, repo, appr)[0] is True and specs.lookup("specs/a/spec.md", appr) is None
    with pytest.raises(ValueError, match="no approval record"):
        specs.migrate_records({"specs/nope/spec.md": "specs/x/spec.md"}, repo, appr)
