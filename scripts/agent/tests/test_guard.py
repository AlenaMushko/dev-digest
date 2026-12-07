"""Scenario tests for scripts/agent/guard_agent_writes.py (run: python3 -m pytest scripts/agent/tests -q)."""
import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import guard_agent_writes as g  # noqa: E402

NO_EXEC = lambda: []  # noqa: E731  (git config without exec-capable drivers)


@pytest.fixture()
def env(tmp_path):
    home = tmp_path / "home"
    run = home / ".claude" / "plans" / "feat" / "runs" / "20261130-000000-abcd"
    for t in ("implementation-planner", "architecture-reviewer", "plan-verifier"):
        (run / "artifacts" / t / "agentAAAA1111").mkdir(parents=True)
    (run / "artifacts" / "plan-verifier" / "agentBBBB2222").mkdir(parents=True)
    (home / ".claude" / "agent-runs").mkdir(parents=True)
    (home / ".claude" / "agent-runs" / "CURRENT.json").write_text(json.dumps({"run_dir": str(run)}))
    (home / ".claude" / "plans" / "feat-plan.md").write_text("approved plan")
    (tmp_path / "outside").mkdir()
    return {"home": home, "run": run, "tmp": tmp_path}


def W(agent, path, agent_id="agentAAAA1111", tool="Write"):
    return {"agent_type": agent, "agent_id": agent_id, "tool_name": tool, "tool_input": {"file_path": str(path)}}


def B(cmd, agent="researcher"):
    return {"agent_type": agent, "agent_id": "agentRRRR9999", "tool_name": "Bash", "tool_input": {"command": cmd}}


def verdict(p, home, surface=NO_EXEC):
    return g.decide(p, home, surface)[0]


# ------------------------------------------------------------------ writes: allowed
def test_main_session_unrestricted(env):
    assert verdict({"tool_name": "Write", "tool_input": {"file_path": "/etc/x"}}, env["home"]) == "allow"
    assert verdict({"tool_name": "Bash", "tool_input": {"command": "rm -rf x"}}, env["home"]) == "allow"


def test_unguarded_agents_untouched(env):
    assert verdict(W("implementer-backend", "/etc/x"), env["home"]) == "allow"


@pytest.mark.parametrize("agent", ["architecture-reviewer", "plan-verifier"])
def test_write_inside_own_dir_allowed(env, agent):
    p = env["run"] / "artifacts" / agent / "agentAAAA1111" / "plan.md"
    assert verdict(W(agent, p), env["home"]) == "allow"
    sub = env["run"] / "artifacts" / agent / "agentAAAA1111" / "sub" / "checkpoint.json"
    assert verdict(W(agent, sub), env["home"]) == "allow"


# ------------------------------------------------------------------ writes: denied
def _own(env, name="r.md", agent="plan-verifier"):
    return env["run"] / "artifacts" / agent / "agentAAAA1111" / name


def test_source_code_denied(env):
    assert verdict(W("plan-verifier", "/Users/olena/Desktop/AI/dev-digest/server/src/app.ts"), env["home"]) == "deny"


def test_agent_config_denied(env):
    assert verdict(W("plan-verifier", "/Users/olena/Desktop/AI/dev-digest/.claude/agents/implementation-planner.md"), env["home"]) == "deny"
    assert verdict(W("plan-verifier", "/Users/olena/Desktop/AI/dev-digest/.claude/settings.json"), env["home"]) == "deny"


def test_approved_plan_denied(env):
    assert verdict(W("plan-verifier", env["home"] / ".claude" / "plans" / "feat-plan.md"), env["home"]) == "deny"


def test_run_files_denied(env):
    for name in ("brief.md", "manifest.jsonl", "env.json"):
        assert verdict(W("plan-verifier", env["run"] / name), env["home"]) == "deny"


def test_other_agent_types_artifacts_denied(env):
    assert verdict(W("plan-verifier", env["run"] / "artifacts" / "architecture-reviewer" / "agentAAAA1111" / "x.md"), env["home"]) == "deny"


def test_other_agent_id_same_type_denied(env):
    p = env["run"] / "artifacts" / "plan-verifier" / "agentBBBB2222" / "x.md"
    assert verdict(W("plan-verifier", p, agent_id="agentAAAA1111"), env["home"]) == "deny"


def test_traversal_denied(env):
    assert verdict(W("plan-verifier", str(_own(env)) + "/../../../../brief.md"), env["home"]) == "deny"
    assert verdict(W("plan-verifier", str(env["run"] / "artifacts" / "plan-verifier" / "agentAAAA1111" / ".." / ".." / ".." / "brief.md")), env["home"]) == "deny"


def test_dotdot_that_stays_inside_is_fine(env):
    p = str(env["run"] / "artifacts" / "plan-verifier" / "agentAAAA1111" / "sub" / ".." / "ok.md")
    assert verdict(W("plan-verifier", p), env["home"]) == "allow"


def test_symlinked_subdir_denied(env):
    d = env["run"] / "artifacts" / "plan-verifier" / "agentAAAA1111"
    os.symlink(env["tmp"] / "outside", d / "escape")
    assert verdict(W("plan-verifier", d / "escape" / "x.md"), env["home"]) == "deny"


def test_symlink_then_dotdot_trick_denied(env):
    d = env["run"] / "artifacts" / "plan-verifier" / "agentAAAA1111"
    os.symlink(env["tmp"] / "outside", d / "escape")
    # lexically inside, but the OS resolves 'escape/..' to the parent of the symlink TARGET
    assert verdict(W("plan-verifier", str(d / "escape" / ".." / "x.md")), env["home"]) == "deny"


def test_symlinked_file_denied(env):
    d = env["run"] / "artifacts" / "plan-verifier" / "agentAAAA1111"
    os.symlink(env["tmp"] / "outside" / "t.md", d / "link.md")
    assert verdict(W("plan-verifier", d / "link.md"), env["home"]) == "deny"


def test_artifact_dir_itself_symlinked_denied(env):
    d = env["run"] / "artifacts" / "plan-verifier" / "agentCCCC3333"
    os.symlink(env["tmp"] / "outside", d)
    assert verdict(W("plan-verifier", d / "x.md", agent_id="agentCCCC3333"), env["home"]) == "deny"


@pytest.mark.parametrize("name", ["x.py", "x.sh", "x.ts", "x", "x.md.exe"])
def test_extensions_denied(env, name):
    assert verdict(W("plan-verifier", _own(env, name)), env["home"]) == "deny"


def test_relative_and_odd_paths_denied(env):
    assert verdict({"agent_type": "plan-verifier", "agent_id": "agentAAAA1111", "tool_name": "Write", "tool_input": {"file_path": "plan.md"}}, env["home"]) == "deny"
    assert verdict({"agent_type": "plan-verifier", "agent_id": "agentAAAA1111", "tool_name": "Write", "tool_input": {}}, env["home"]) == "deny"
    assert verdict({"agent_type": "plan-verifier", "agent_id": "agentAAAA1111", "tool_name": "Write", "tool_input": {"file_path": "/a\x00b.md"}}, env["home"]) == "deny"
    assert verdict(W("plan-verifier", env["run"] / "artifacts" / "plan-verifier" / "agentAAAA1111"), env["home"]) == "deny"


def test_bad_agent_id_denied(env):
    assert verdict(W("plan-verifier", _own(env), agent_id="../../x"), env["home"]) == "deny"
    assert verdict({"agent_type": "plan-verifier", "tool_name": "Write", "tool_input": {"file_path": str(_own(env))}}, env["home"]) == "deny"


def test_fail_closed_without_run_pointer(env):
    (env["home"] / ".claude" / "agent-runs" / "CURRENT.json").unlink()
    assert verdict(W("plan-verifier", _own(env)), env["home"]) == "deny"


def test_tampered_pointer_outside_plans_denied(env):
    evil = env["tmp"] / "evilrun"
    (evil / "artifacts" / "plan-verifier" / "agentAAAA1111").mkdir(parents=True)
    (env["home"] / ".claude" / "agent-runs" / "CURRENT.json").write_text(json.dumps({"run_dir": str(evil)}))
    assert verdict(W("plan-verifier", evil / "artifacts" / "plan-verifier" / "agentAAAA1111" / "x.md"), env["home"]) == "deny"


def test_other_file_tools_denied(env):
    for tool in ("Edit", "MultiEdit", "NotebookEdit"):
        for agent in ("architecture-reviewer", "plan-verifier", "researcher"):
            assert verdict(W(agent, _own(env), tool=tool), env["home"]) == "deny"


@pytest.mark.parametrize("agent", ["architecture-reviewer", "plan-verifier"])
def test_writers_have_no_bash(env, agent):
    assert verdict(B("git log -1", agent=agent), env["home"]) == "deny"


def test_researcher_cannot_write(env):
    assert verdict(W("researcher", _own(env, agent="researcher")), env["home"]) == "deny"


# ------------------------------------------------------------------ researcher bash
@pytest.mark.parametrize("cmd", [
    "git log --oneline -n 20", "git show HEAD~1:server/src/app.ts", "git blame -L 1,40 server/src/app.ts",
    "git diff HEAD~3 HEAD --stat", "git ls-files -m -o --exclude-standard", "git cat-file -p HEAD:README.md",
    "git log --grep='fix: a (b)' -n 5", "git branch", "git tag", "git branch --list", "git branch -a", "git tag --list", "git rev-parse HEAD",
    "rg -n 'workspaceId' server/src", "grep -rn foo server/src", "ls -la server", "wc -l README.md", "head -n 5 README.md",
])
def test_researcher_allowed(env, cmd):
    assert verdict(B(cmd), env["home"]) == "allow", cmd


@pytest.mark.parametrize("cmd", [
    "git log | head", "git log > out.txt", "git log >> out.txt", "git log; rm -rf x", "git log && rm x", "git log & rm x",
    "echo hi > f", "cat a > b", "git log $(whoami)", "git log `id`", "git log ${HOME}", "git log\nrm x",
    "FOO=1 git log", "git -c core.pager=x log", "git -C /tmp log", "git config user.name x", "git push", "git commit -m x",
    "git checkout main", "git reset --hard", "git clean -fdx", "git stash", "git status", "git fetch", "git apply p.diff",
    "git branch newbranch", "git branch -v newbranch", "git branch -vv x", "git branch --verbose x", "git branch --list -dr origin/x",
    "git branch -a -dr x", "git branch --list --del x", "git branch --list --set-upstream-to=origin/x", "git branch -l -fd x",
    "git branch --list -- x", "git branch --list=x -m y", "git tag -l -d v1", "git tag -ld v1", "git tag --list --del v1",
    "git branch -n5", "git tag v1 HEAD", "git tag -a v1 -m x", "git tag --force v1", "git tag --contains=HEAD -fa v1", "git branch -D x", "git branch -m a b", "git tag v1", "git tag -d v1",
    "git diff --output=f.txt", "git log --output=f", "git show --textconv HEAD:x", "git cat-file --filters HEAD:x",
    "git diff --ext-diff", "git grep -O less foo", "git log --paginate",
    "rg --pre 'sh -c x' foo", "rg --pre=cmd foo", "rg -z foo", "rg --search-zip foo", "rg --hostname-bin=x foo",
    "sed -i s/a/b/ f", "python3 -c 'open(1)'", "node -e x", "bash -c 'rm x'", "sh -c x", "cp a b", "mv a b", "rm a", "tee f",
    "find . -delete", "awk '{print}' f", "curl http://x", "tail -f x | cat", "ls (x)", "cat <(ls)", "git log \\\n x", "2>&1 git log",
    "", "   ",
])
def test_researcher_denied(env, cmd):
    assert verdict(B(cmd), env["home"]) == "deny", repr(cmd)


@pytest.mark.parametrize("cmd", [
    "git branch -v", "git branch -vv", "git branch -r", "git branch --list 'feat/*'", "git branch -a --contains HEAD",
    "git branch --merged=main", "git branch --show-current", "git tag -n", "git tag -n v1", "git tag -l 'v1.*'",
    "git tag --contains HEAD", "git tag --points-at=HEAD", "git tag --list --no-column",
])
def test_researcher_branch_tag_listing_variants_allowed(env, cmd):
    assert verdict(B(cmd), env["home"]) == "allow", cmd


def test_researcher_git_disabled_when_exec_drivers_configured(env):
    assert verdict(B("git log -1"), env["home"], surface=lambda: ["diff.x.textconv"]) == "deny"
    assert verdict(B("rg foo"), env["home"], surface=lambda: ["diff.x.textconv"]) == "allow"  # not a git command


def test_researcher_git_denied_when_config_unreadable(env):
    def boom():
        raise RuntimeError("no git")
    assert verdict(B("git log -1"), env["home"], surface=boom) == "deny"


def test_exec_config_regex():
    for l in ("diff.external=x", "diff.foo.textconv=cat", "filter.lfs.clean=git-lfs", "core.fsmonitor=true"):
        assert g.GIT_EXEC_CONFIG.match(l), l
    for l in ("user.name=x", "core.editor=vim", "alias.co=checkout"):
        assert not g.GIT_EXEC_CONFIG.match(l), l


def test_lfs_standard_drivers_exempt_but_tampered_ones_are_not():
    ok = ["filter.lfs.clean=git-lfs clean -- %f", "filter.lfs.smudge=git-lfs smudge -- %f", "filter.lfs.process=git-lfs filter-process"]
    bad = ["filter.lfs.clean=git-lfs clean -- %f; touch x", "filter.lfs.smudge=sh -c evil", "filter.foo.clean=git-lfs clean -- %f",
           "filter.lfs.process=git-lfs filter-process --x"]
    assert all(g.LFS_STANDARD.match(l) for l in ok)
    assert not any(g.LFS_STANDARD.match(l) for l in bad)
    assert all(g.GIT_EXEC_CONFIG.match(l) and not g.LFS_STANDARD.match(l) for l in bad)


# ------------------------------------------------------------------ SubagentStart + main()
def test_subagent_start_creates_dir_and_reports_path(env):
    out = g.subagent_start({"agent_type": "plan-verifier", "agent_id": "agentCCCC3333"}, env["home"])
    d = env["run"] / "artifacts" / "plan-verifier" / "agentCCCC3333"
    assert d.is_dir() and str(d) in out["hookSpecificOutput"]["additionalContext"]
    assert g.subagent_start({"agent_type": "implementer-backend", "agent_id": "agentDDDD4444"}, env["home"]) is None


def test_subagent_start_without_run_forbids_writes(env):
    (env["home"] / ".claude" / "agent-runs" / "CURRENT.json").unlink()
    out = g.subagent_start({"agent_type": "plan-verifier", "agent_id": "agentAAAA1111"}, env["home"])
    assert "may NOT write" in out["hookSpecificOutput"]["additionalContext"]


def test_cli_exit_codes(env, monkeypatch):
    import io
    monkeypatch.setattr(Path, "home", lambda: env["home"])
    monkeypatch.setattr(g, "git_exec_surface", NO_EXEC)

    def run(payload):
        monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(payload)))
        monkeypatch.setattr(sys, "argv", ["guard"])
        return g.main()
    assert run(W("plan-verifier", _own(env))) == 0
    assert run(W("plan-verifier", "/etc/passwd")) == 2
    assert run({"tool_name": "Write", "tool_input": {"file_path": "/etc/x"}}) == 0
    monkeypatch.setattr(sys, "stdin", io.StringIO("not json"))
    assert g.main() == 0  # malformed payload never bricks the main session
    log = (env["home"] / ".claude" / "agent-runs" / "guard.log").read_text().splitlines()
    assert any(json.loads(l)["verdict"] == "deny" for l in log) and any(json.loads(l)["verdict"] == "allow" for l in log)


# ---------------------------------------------------------------- spec-creator (bound to ONE feature dir)
FD = "specs/F001-demo"


@pytest.fixture()
def repo(tmp_path, env):
    r = tmp_path / "repo"
    for d in (f"{FD}/spec", f"{FD}/F001-01-api/spec", "specs/F002-other/spec", "client/specs/F003-ui/spec", "docs/specs/old", "server/src"):
        (r / d).mkdir(parents=True)
    set_feature_dir(env, FD)
    return r


def set_feature_dir(env, fd):
    ptr = env["home"] / ".claude" / "agent-runs" / "CURRENT.json"
    ptr.write_text(json.dumps({"run_dir": str(env["run"]), "feature_dir": fd}))


def S(path, tool="Write", **ti):
    return {"agent_type": "spec-creator", "agent_id": "agentSPEC001", "tool_name": tool, "tool_input": {"file_path": str(path), **ti}}


def D(p, env, repo):
    return g.decide(p, env["home"], NO_EXEC, repo)[0]


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_spec_creator_writes_only_the_bound_spec(env, repo, tool):
    assert D(S(repo / FD / "spec" / "SPEC.md", tool), env, repo) == "allow"


def test_spec_creator_sub_feature_binding(env, repo):
    set_feature_dir(env, f"{FD}/F001-01-api")
    assert D(S(repo / FD / "F001-01-api" / "spec" / "SPEC.md"), env, repo) == "allow"
    assert D(S(repo / FD / "spec" / "SPEC.md"), env, repo) == "deny"  # the parent is another feature dir


@pytest.mark.parametrize("rel", [
    "specs/F002-other/spec/SPEC.md",            # another feature: isolation
    "client/specs/F003-ui/spec/SPEC.md",        # another package's feature
    f"{FD}/plan/PLAN.md", f"{FD}/spec/NOTES.md", f"{FD}/SPEC.md", f"{FD}/F001-01-api/spec/SPEC.md",
    "docs/specs/old/SPEC.md", "server/src/a.ts", "README.md", ".claude/agents/spec-creator.md",
    f"{FD}/spec/../../../server/src/a.ts", "../outside/SPEC.md",
])
def test_spec_creator_everything_else_denied(env, repo, rel):
    assert D(S(repo / rel), env, repo) == "deny"


def test_spec_creator_denied_without_bound_feature_dir(env, repo):
    set_feature_dir(env, None)
    assert D(S(repo / FD / "spec" / "SPEC.md"), env, repo) == "deny"
    (env["home"] / ".claude" / "agent-runs" / "CURRENT.json").unlink()
    assert D(S(repo / FD / "spec" / "SPEC.md"), env, repo) == "deny"


def test_spec_creator_invalid_bound_dir_denied(env, repo):
    for bad in ("../x", "specs/m9-legacy", "specs/F001-demo/../../server", "specs"):
        set_feature_dir(env, bad)
        assert D(S(repo / FD / "spec" / "SPEC.md"), env, repo) == "deny", bad


def test_spec_creator_symlink_denied(env, repo):
    (repo / "server" / "src" / "a.ts").write_text("x")
    (repo / FD / "spec" / "SPEC.md").symlink_to(repo / "server/src/a.ts")
    assert D(S(repo / FD / "spec" / "SPEC.md"), env, repo) == "deny"


def test_spec_creator_symlinked_spec_dir_denied(env, repo):
    import shutil
    shutil.rmtree(repo / FD / "spec")
    (repo / FD / "spec").symlink_to(repo / "server" / "src")
    assert D(S(repo / FD / "spec" / "SPEC.md"), env, repo) == "deny"


@pytest.mark.parametrize("status", ["approved", "implemented", "Approved"])
@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_approved_spec_is_immutable_even_when_emptied(env, repo, status, tool):
    (repo / FD / "spec" / "SPEC.md").write_text(f"# Spec: x\nSpec ID: F001\nStatus: {status}\n")
    assert D(S(repo / FD / "spec" / "SPEC.md", tool, content=""), env, repo) == "deny"


def test_draft_spec_stays_editable_and_unreadable_file_fails_closed(env, repo):
    f = repo / FD / "spec" / "SPEC.md"
    f.write_text("# Spec: x\nStatus: draft\n")
    assert D(S(f, "Edit", old_string="a", new_string="b"), env, repo) == "allow"
    f.chmod(0)
    try:
        if os.access(f, os.R_OK):
            pytest.skip("running as a user that ignores file modes")
        assert D(S(f), env, repo) == "deny"
    finally:
        f.chmod(0o644)


@pytest.mark.parametrize("ti", [{"content": "# S\nStatus: approved\n"}, {"new_string": "Status: implemented"},
                                {"edits": [{"old_string": "a", "new_string": "Status: approved"}]}])
def test_agent_cannot_set_approved_status(env, repo, ti):
    tool = "MultiEdit" if "edits" in ti else "Write"
    assert D(S(repo / FD / "spec" / "SPEC.md", tool, **ti), env, repo) == "deny"


@pytest.mark.parametrize("tool", ["Bash", "NotebookEdit"])
def test_spec_creator_no_bash_or_notebook(env, repo, tool):
    p = {"agent_type": "spec-creator", "agent_id": "agentSPEC001", "tool_name": tool, "tool_input": {"command": "ls"}}
    assert D(p, env, repo) == "deny"


def test_spec_creator_relative_path_denied(env, repo):
    assert D(S(f"{FD}/spec/SPEC.md"), env, repo) == "deny"


def test_subagent_start_tells_spec_creator_its_file_and_the_date(env, repo):
    out = g.subagent_start({"agent_type": "spec-creator", "agent_id": "agentSPEC001"}, env["home"])["hookSpecificOutput"]["additionalContext"]
    assert f"{FD}/spec/SPEC.md" in out and out.startswith("Today: 20")
    set_feature_dir(env, None)
    out = g.subagent_start({"agent_type": "spec-creator", "agent_id": "agentSPEC001"}, env["home"])["hookSpecificOutput"]["additionalContext"]
    assert "may NOT write" in out


# ---------------------------------------------------------------- implementation-planner (PLAN.md of the bound feature, spec must verify)
import specs  # noqa: E402


@pytest.fixture()
def prepo(tmp_path, env):
    r = tmp_path / "prepo"
    for d in (f"{FD}/spec", f"{FD}/plan", "specs/F002-other/plan", "server/src"):
        (r / d).mkdir(parents=True)
    ptr = env["home"] / ".claude" / "agent-runs" / "CURRENT.json"
    ptr.write_text(json.dumps({"run_dir": str(env["run"]), "feature_dir": FD}))
    spec = r / FD / "spec" / "SPEC.md"
    spec.write_text("# Spec: x\nSpec ID: F001\nParent: none\nCreated: 2026-12-07\nStatus: draft\nSupersedes: none\n")
    env["spec"], env["appr"] = spec, env["home"] / ".claude" / "plans" / "approvals.json"
    return r


def P(path, tool="Write", **ti):
    return {"agent_type": "implementation-planner", "agent_id": "agentPLAN001", "tool_name": tool, "tool_input": {"file_path": str(path), **ti}}


def approve_spec(env, repo):
    specs.approve(env["spec"], repo, env["appr"])


@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_planner_writes_only_its_plan_once_the_spec_is_approved(env, prepo, tool):
    assert D(P(prepo / FD / "plan" / "PLAN.md", tool), env, prepo) == "deny"  # spec still draft: fail closed
    approve_spec(env, prepo)
    assert D(P(prepo / FD / "plan" / "PLAN.md", tool), env, prepo) == "allow"


@pytest.mark.parametrize("rel", ["specs/F002-other/plan/PLAN.md", f"{FD}/spec/SPEC.md", f"{FD}/plan/NOTES.md", "server/src/a.ts",
                                 ".claude/agents/x.md", f"{FD}/plan/../../../server/src/a.ts"])
def test_planner_everything_else_denied(env, prepo, rel):
    approve_spec(env, prepo)
    assert D(P(prepo / rel), env, prepo) == "deny"


def test_planner_denied_when_spec_tampered_deleted_or_record_missing(env, prepo):
    approve_spec(env, prepo)
    plan = prepo / FD / "plan" / "PLAN.md"
    assert D(P(plan), env, prepo) == "allow"
    env["spec"].write_text(env["spec"].read_text() + "\nextra\n")
    assert D(P(plan), env, prepo) == "deny"
    env["spec"].unlink()
    assert D(P(plan), env, prepo) == "deny"
    env["appr"].unlink()
    assert D(P(plan), env, prepo) == "deny"


def test_approved_plan_immutable_and_status_cannot_be_set(env, prepo):
    approve_spec(env, prepo)
    plan = prepo / FD / "plan" / "PLAN.md"
    assert D(P(plan, content="# Plan\nStatus: approved\n"), env, prepo) == "deny"
    plan.write_text("# Plan\nPlan for: F001\nCreated: 2026-12-07\nStatus: draft\nSpec: x\n")
    assert D(P(plan, content="# Plan v2\nStatus: draft\n"), env, prepo) == "allow"
    plan.write_text("# Plan\nStatus: approved\n")
    assert D(P(plan, content=""), env, prepo) == "deny"


def test_planner_needs_a_bound_feature_dir_and_has_no_bash(env, prepo):
    approve_spec(env, prepo)
    (env["home"] / ".claude" / "agent-runs" / "CURRENT.json").unlink()
    assert D(P(prepo / FD / "plan" / "PLAN.md"), env, prepo) == "deny"
    for tool in ("Bash", "NotebookEdit"):
        p = {"agent_type": "implementation-planner", "agent_id": "agentPLAN001", "tool_name": tool, "tool_input": {"command": "ls"}}
        assert D(p, env, prepo) == "deny"


def test_plan_approval_requires_an_intact_spec(env, prepo):
    plan = prepo / FD / "plan" / "PLAN.md"
    plan.write_text("# Plan\nPlan for: F001\nCreated: 2026-12-07\nStatus: draft\nSpec: x\n")
    with pytest.raises(ValueError, match="spec is approved"):
        specs.approve(plan, prepo, env["appr"])
    approve_spec(env, prepo)
    specs.approve(plan, prepo, env["appr"])
    assert specs.verify(plan, prepo, env["appr"])[0] is True
    plan.write_text(plan.read_text() + "x")
    assert specs.verify(plan, prepo, env["appr"])[0] is False


def test_subagent_start_tells_planner_its_file(env, prepo):
    out = g.subagent_start({"agent_type": "implementation-planner", "agent_id": "agentPLAN001"}, env["home"])["hookSpecificOutput"]["additionalContext"]
    assert f"{FD}/plan/PLAN.md" in out and out.startswith("Today: 20")


# ---------------------------------------------------------------- confined agents: locked tests and workflow state
import lock_tests as lt  # noqa: E402

CONFINED_AGENTS = ["implementer-backend", "implementer-ui", "test-writer", "doc-writer"]


def C(agent, path, tool="Write", **ti):
    return {"agent_type": agent, "agent_id": "agentCONF001", "tool_name": tool, "tool_input": {"file_path": str(path), **ti}}


@pytest.fixture()
def crepo(tmp_path, env):
    r = tmp_path / "crepo"
    for d in ("server/test", "server/src", ".claude/agents", "scripts/agent", "client/src"):
        (r / d).mkdir(parents=True)
    (r / "server/test/locked.test.ts").write_text("it('AC-1 x', () => {})\n")
    (r / "server/test/free.test.ts").write_text("it('unit', () => {})\n")
    lt.lock(["server/test/locked.test.ts"], env["run"], r, env["home"] / ".claude" / "plans" / "approvals.json")
    return r


@pytest.mark.parametrize("agent", CONFINED_AGENTS)
@pytest.mark.parametrize("tool", ["Write", "Edit", "MultiEdit"])
def test_confined_agents_cannot_touch_locked_tests(env, crepo, agent, tool):
    assert D(C(agent, crepo / "server/test/locked.test.ts", tool), env, crepo) == "deny"
    assert D(C(agent, crepo / "server/test/../test/locked.test.ts", tool), env, crepo) == "deny"


def test_locked_test_behind_a_symlink_is_still_denied(env, crepo):
    (crepo / "server/src/alias.ts").symlink_to(crepo / "server/test/locked.test.ts")
    assert D(C("implementer-backend", crepo / "server/src/alias.ts"), env, crepo) == "deny"


@pytest.mark.parametrize("agent", ["implementer-backend", "implementer-ui", "test-writer"])
def test_confined_agents_keep_normal_repo_access(env, crepo, agent):
    for rel in ("server/test/free.test.ts", "server/test/new.test.ts", "server/src/a.ts", "client/src/x.tsx"):
        assert D(C(agent, crepo / rel), env, crepo) == "allow", rel


@pytest.mark.parametrize("agent", CONFINED_AGENTS)
@pytest.mark.parametrize("rel", [".claude/agents/x.md", "scripts/agent/guard_agent_writes.py", ".git/config", "server/clones/r/a.ts"])
def test_confined_agents_cannot_touch_agent_configs_guard_or_git(env, crepo, agent, rel):
    if agent == "doc-writer" and rel == DOC_README:
        pytest.skip("exception")
    assert D(C(agent, crepo / rel), env, crepo) == "deny"


DOC_README = ".claude/agents/README.md"


def test_doc_writer_may_edit_only_the_agents_readme(env, crepo):
    assert D(C("doc-writer", crepo / DOC_README), env, crepo) == "allow"
    assert D(C("implementer-backend", crepo / DOC_README), env, crepo) == "deny"


@pytest.mark.parametrize("agent", CONFINED_AGENTS)
def test_confined_agents_cannot_write_workflow_state(env, crepo, agent):
    home = env["home"]
    for p in (env["run"] / "locked-tests.json", home / ".claude" / "plans" / "approvals.json", home / ".claude" / "agent-runs" / "CURRENT.json",
              home / ".claude" / "plans" / "feat" / "plan.md", env["run"] / "brief.md"):
        assert D(C(agent, p), env, crepo) == "deny", p


def test_unreadable_lock_manifest_fails_closed_for_test_files(env, crepo):
    (env["run"] / "locked-tests.json").write_text("not json")
    assert D(C("implementer-backend", crepo / "server/test/free.test.ts"), env, crepo) == "deny"
    assert D(C("implementer-backend", crepo / "server/src/a.ts"), env, crepo) == "allow"


def test_no_manifest_means_no_locked_tests(env, crepo):
    (env["run"] / "locked-tests.json").unlink()
    assert D(C("implementer-backend", crepo / "server/test/locked.test.ts"), env, crepo) == "allow"


@pytest.mark.parametrize("cmd,verdict_", [("scripts/agent/with-env.sh pnpm test -- a.test.ts", "allow"), ("git status --short", "allow"),
                                          ("sed -i s/a/b/ ~/.claude/plans/x/runs/r/locked-tests.json", "deny"),
                                          ("rm /Users/u/.claude/plans/approvals.json", "deny"), ("cat .claude/settings.json", "deny"),
                                          ("echo x > $HOME/.claude/agent-runs/CURRENT.json", "deny")])
def test_confined_bash_blocks_commands_that_name_workflow_state(env, crepo, cmd, verdict_):
    p = {"agent_type": "implementer-backend", "agent_id": "agentCONF001", "tool_name": "Bash", "tool_input": {"command": cmd}}
    assert D(p, env, crepo) == verdict_


def test_confined_agents_log_only_denials(env, monkeypatch):
    import io
    monkeypatch.setattr(Path, "home", lambda: env["home"])
    monkeypatch.setattr(sys, "argv", ["guard"])
    for path, code in (("/etc/hosts", 0), (str(env["home"] / ".claude" / "x"), 2)):
        monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(C("implementer-ui", path))))
        assert g.main() == code
    log = [json.loads(l) for l in (env["home"] / ".claude" / "agent-runs" / "guard.log").read_text().splitlines()]
    assert [e["verdict"] for e in log if e["agent_type"] == "implementer-ui"] == ["deny"]


@pytest.mark.parametrize("agent", CONFINED_AGENTS)
@pytest.mark.parametrize("rel", ["specs/F001-demo/spec/SPEC.md", "specs/F001-demo/plan/PLAN.md", "server/specs/F002-x/F002-01-y/spec/SPEC.md"])
def test_confined_agents_cannot_write_spec_or_plan(env, crepo, agent, rel):
    assert D(C(agent, crepo / rel), env, crepo) == "deny", rel
