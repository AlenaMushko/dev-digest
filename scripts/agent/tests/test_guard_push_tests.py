"""Tests for scripts/agent/guard_push_tests.py (run: python3 -m pytest scripts/agent/tests/test_guard_push_tests.py -q).

Suites are never really run here: the runner / subprocess is faked. Git is only used locally in
throwaway repos (no remote, no network, no push).
"""
import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import guard_push_tests as g  # noqa: E402

ZERO = "0" * 40


# ---------- helpers ----------
def passing(root, suite):
    return g.SuiteResult(suite.package, "pass", 0, "Tests: 3 passed (3)")


def recorder(result_for=None):
    calls = []

    def run(root, suite):
        calls.append(suite.package)
        return (result_for or passing)(root, suite)
    run.calls = calls
    return run


def sh(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True,
                          env={"PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": str(cwd), "GIT_CONFIG_NOSYSTEM": "1",
                                "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                                "GIT_COMMITTER_EMAIL": "t@t"}).stdout.strip()


@pytest.fixture()
def repo(tmp_path, monkeypatch):
    monkeypatch.delenv("GIT_DIR", raising=False)
    r = tmp_path / "repo"
    r.mkdir()
    sh(r, "init", "-q", "-b", "main")
    (r / "README.md").write_text("x")
    sh(r, "add", "-A")
    sh(r, "commit", "-qm", "base")
    base = sh(r, "rev-parse", "HEAD")
    sh(r, "update-ref", "refs/remotes/origin/main", base)    # pretend the base is already published
    return r


def commit(r, rel, text="x"):
    f = r / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(text)
    sh(r, "add", "-A")
    sh(r, "commit", "-qm", f"edit {rel}")
    return sh(r, "rev-parse", "HEAD")


# ---------- which commands are a real push ----------
@pytest.mark.parametrize("cmd", [
    "git push",
    "git push origin main",
    "git -C /tmp/x push origin HEAD",
    "git -c core.sshCommand=ssh push",
    "/usr/bin/git push --force-with-lease origin feat",
    "cd server && git push -u origin feat",
    "npm test; git push",
    "npm test || git push",
    "npm test | git push",
    "(git push)",
    "git push --tags",
    "git push origin v1 --tags",
    "git push --follow-tags",
    "git push --mirror",
    "git push --all origin",
    "git push origin :old main",                 # mixed deletion + publication
    "git push --delete --tags origin",
    "FOO=1 git push",
    "env FOO=1 git push",
    "sudo -u deploy git push",
    "timeout 60 git push",
    "bash -c 'git push origin main'",
    'sh -c "git push"',
    "eval 'git push'",
    "echo $(git push)",
    "echo `git push`",
    'echo "$(git push)"',
    "bash <<'EOF'\ngit push\nEOF",
    "cat <<EOF | bash\ngit push\nEOF",
    "bash <<< 'git push'",
    "echo hi\ngit push",
    "git push # because",
    "git push 2>&1 | tail -5",
    "xargs git push",
    "git push -o ci.skip origin main",
])
def test_real_push_is_detected(cmd):
    assert g.needs_gate(cmd) is True, cmd


@pytest.mark.parametrize("cmd", [
    "git status",
    "git commit -m 'git push later'",
    'git commit -m "fix: git push hook"',
    "echo 'git push'",
    'echo "run git push now"',
    "# git push",
    "ls # git push origin",
    "cat <<EOF\ngit push origin main\nEOF",
    "cat <<'EOF' > notes.md\nrun: git push\nEOF",
    "git log --grep='git push'",
    "gh pr view 12",
    "git pull",
    "git fetch origin",
    "python3 scripts/agent/guard_push_tests.py --check",
    "git config alias.p push",
    "",
])
def test_non_push_commands_do_not_trigger(cmd):
    assert g.needs_gate(cmd) is False, cmd


@pytest.mark.parametrize("cmd", [
    "git push --dry-run",
    "git push -n origin main",
    "git push origin main --dry-run",
    "git push --delete origin old-branch",
    "git push -d origin old-branch",
    "git push origin --delete a b",
    "git push origin :old-branch",
    "git push origin :a :b",
])
def test_dry_run_and_deletion_only_are_not_publishing(cmd):
    assert g.needs_gate(cmd) is False, cmd


def test_chained_dry_run_then_real_push_is_still_gated():
    assert g.needs_gate("git push --dry-run && git push") is True


def test_git_alias_for_push_is_followed():
    aliases = {"ship": "push origin HEAD", "up": "!git push", "st": "status"}
    assert g.needs_gate("git ship", aliases.get) is True
    assert g.needs_gate("git up", aliases.get) is True
    assert g.needs_gate("git st", aliases.get) is False
    assert g.needs_gate("git -c alias.zz=push zz origin main") is True
    assert g.needs_gate("git -c alias.zz=push zz --dry-run") is False


# ---------- package selection ----------
@pytest.mark.parametrize("paths,expected", [
    (["server/src/a.ts"], ["server"]),
    (["client/src/a.tsx"], ["client"]),
    (["mcp/src/a.ts"], ["mcp"]),
    (["reviewer-core/src/a.ts"], ["reviewer-core", "server"]),     # server consumes it as TS source
    (["server/src/vendor/shared/eval.ts"], ["reviewer-core", "mcp", "server", "client"]),
    (["client/src/vendor/shared/eval.ts"], ["reviewer-core", "mcp", "server", "client"]),
    (["client/pnpm-lock.yaml"], ["client"]),                        # dependency change
    (["reviewer-core/package-lock.json"], ["reviewer-core", "server"]),
    (["server/tsconfig.json"], ["server"]),
    (["docs/agent-prompts/security.md"], ["server"]),              # seeded into the DB
    (["README.md", "docs/x.md", "specs/a/spec.md", "e2e/run.ts", ".claude/settings.json",
      "evals/agents/x.eval.ts"], []),
    (["scripts/check-contracts.sh"], ["reviewer-core", "mcp", "server", "client"]),     # unknown -> all
    (["package.json"], ["reviewer-core", "mcp", "server", "client"]),
    ([".github/workflows/client.yml"], ["reviewer-core", "mcp", "server", "client"]),
    (["client/a.ts", "mcp/b.ts"], ["mcp", "client"]),
])
def test_select_packages(paths, expected):
    assert g.select_packages(paths)[0] == expected


def test_suite_commands_are_fixed_allowlist_without_integration_or_e2e():
    assert set(g.SUITES) == {"server", "client", "reviewer-core", "mcp"}
    assert g.SUITES["server"].args == ("run", "--exclude", "**/*.it.test.ts")
    for suite in g.SUITES.values():
        assert suite.args[0] == "run"
        assert not any("e2e" in a or "eval" in a for a in suite.args)


# ---------- evaluate / verdicts ----------
def out(*paths, **kw):
    return g.Outgoing(paths=set(paths), **kw)


def test_passing_tests_allow(tmp_path):
    rec = recorder()
    v = g.evaluate(tmp_path, out("client/src/a.ts"), set(), rec)
    assert v.ok and rec.calls == ["client"]


def test_failing_tests_deny_and_name_the_package(tmp_path):
    def run(root, suite):
        if suite.package == "server":
            return g.SuiteResult("server", "fail", 1, "Tests: 1 failed | 9 passed (10)")
        return passing(root, suite)
    v = g.evaluate(tmp_path, out("reviewer-core/src/a.ts"), set(), recorder(run))
    text = "\n".join(v.lines)
    assert not v.ok and "server: FAIL (exit 1)" in text and "reviewer-core: PASS" in text
    assert "cd server && pnpm exec vitest run" in text


def test_timeout_and_execution_error_deny(tmp_path):
    for status in ("timeout", "error"):
        v = g.evaluate(tmp_path, out("mcp/src/a.ts"), set(),
                       lambda r, s, st=status: g.SuiteResult(s.package, st, None, "boom"))
        assert not v.ok, status


def test_crashing_runner_denies(tmp_path):
    def boom(root, suite):
        raise RuntimeError("secret-token-123 leaked in message")
    v = g.evaluate(tmp_path, out("mcp/src/a.ts"), set(), boom)
    text = "\n".join(v.lines)
    assert not v.ok and "RuntimeError" in text and "secret-token-123" not in text


def test_no_affected_package_runs_nothing(tmp_path):
    rec = recorder()
    assert g.evaluate(tmp_path, out("docs/a.md", "specs/x.md"), set(), rec).ok and rec.calls == []


def test_unknown_change_set_falls_back_to_all_suites(tmp_path):
    rec = recorder()
    g.evaluate(tmp_path, out(widen_all="remote tip is not present locally"), set(), rec)
    assert rec.calls == list(g.ALL)


def test_uncommitted_changes_extend_selection(tmp_path):
    rec = recorder()
    g.evaluate(tmp_path, out("mcp/src/a.ts"), {"client/src/b.tsx"}, rec)
    assert rec.calls == ["mcp", "client"]


def test_deletion_only_push_is_allowed_without_tests(tmp_path):
    rec = recorder()
    assert g.evaluate(tmp_path, out(only_deletes=True), set(), rec).ok and rec.calls == []


def test_unverifiable_push_is_denied(tmp_path):
    v = g.evaluate(tmp_path, out(deny="the pushed commit is not the checked-out HEAD"), set(), recorder())
    assert not v.ok


# ---------- real suite runner (Popen faked) ----------
class FakeProc:
    def __init__(self, output="", code=0, hang=False):
        self.output, self.returncode, self.hang, self.pid = output, code, hang, 999999
        self.killed = False

    def communicate(self, timeout=None):
        if self.hang and not self.killed:
            self.killed = True
            raise subprocess.TimeoutExpired("vitest", timeout)
        return self.output, None


@pytest.fixture()
def pkg_root(tmp_path):
    for p in g.ALL:
        b = tmp_path / p / "node_modules" / ".bin"
        b.mkdir(parents=True)
        (b / "vitest").write_text("#!/bin/sh\n")
    return tmp_path


def test_run_suite_uses_argv_no_shell_and_minimal_env(pkg_root, monkeypatch):
    seen = {}

    def popen(argv, **kw):
        seen.update(argv=argv, **kw)
        return FakeProc("Tests  3 passed (3)\n", 0)
    monkeypatch.setattr(g.subprocess, "Popen", popen)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-SECRET")
    monkeypatch.setenv("GITHUB_TOKEN", "ghp_SECRET")
    monkeypatch.setenv("DATABASE_URL", "postgres://u:p@h/db")
    res = g.run_suite(pkg_root, g.SUITES["server"])
    assert res.status == "pass"
    assert isinstance(seen["argv"], list) and seen["shell"] is False
    assert seen["argv"][0].endswith("server/node_modules/.bin/vitest")
    assert seen["argv"][1:] == ["run", "--exclude", "**/*.it.test.ts"]
    assert not any(k for k in seen["env"] if "KEY" in k or "TOKEN" in k or "DATABASE" in k)
    assert "sk-ant-SECRET" not in json.dumps(seen["env"])
    assert seen["env"]["CI"] == "1"


def test_run_suite_failure_keeps_only_sanitized_summary(pkg_root, monkeypatch):
    raw = ("stdout | test/a.test.ts\nAPI_KEY=sk-ant-SUPERSECRET\nAuthorization: Bearer abc.def\n"
           " FAIL  test/a.test.ts > logs the token ghp_SECRET\n"
           " FAIL  ../../etc/passwd\n"
           "Error: connect postgres://user:hunter2@db/x\n"
           " Test Files  1 failed | 2 passed (3)\n      Tests  1 failed | 8 passed (9)\n")
    monkeypatch.setattr(g.subprocess, "Popen", lambda *a, **k: FakeProc(raw, 1))
    res = g.run_suite(pkg_root, g.SUITES["client"])
    blob = json.dumps(res.__dict__)
    assert res.status == "fail" and res.exit_code == 1
    assert "1 failed | 8 passed (9)" in res.detail and "test/a.test.ts" in res.detail
    for leak in ("sk-ant", "SUPERSECRET", "Bearer", "ghp_", "hunter2", "postgres://", "passwd"):
        assert leak not in blob


def test_run_suite_timeout_kills_group_and_denies(pkg_root, monkeypatch):
    proc = FakeProc(hang=True)
    killed = []
    monkeypatch.setattr(g.subprocess, "Popen", lambda *a, **k: proc)
    monkeypatch.setattr(g.os, "killpg", lambda pid, sig: killed.append((pid, sig)))
    res = g.run_suite(pkg_root, g.SUITES["mcp"])
    assert res.status == "timeout" and killed and killed[0][0] == proc.pid


def test_run_suite_missing_binary_and_start_failure_are_errors(tmp_path, pkg_root, monkeypatch):
    assert g.run_suite(tmp_path, g.SUITES["mcp"]).status == "error"      # no node_modules at all

    def nope(*a, **k):
        raise OSError("exec format error")
    monkeypatch.setattr(g.subprocess, "Popen", nope)
    assert g.run_suite(pkg_root, g.SUITES["mcp"]).status == "error"


def test_sanitize_drops_everything_but_counters_and_safe_paths():
    s = g.sanitize_summary("\x1b[31m FAIL \x1b[0m  src/a.test.ts\nsecret=abc\n Tests  2 failed (2)\n")
    assert s == "Tests: 2 failed (2); failed files: src/a.test.ts"
    assert g.sanitize_summary("Tests  3 passed; rm -rf / (3)\n") == ""


# ---------- outgoing commits (real local git, no remote) ----------
def test_outgoing_unpushed_collects_paths_and_dirty_state(repo):
    commit(repo, "mcp/src/a.ts")
    (repo / "client").mkdir()
    (repo / "client" / "x.tsx").write_text("untracked")
    o = g.outgoing_unpushed(repo)
    assert o.paths == {"mcp/src/a.ts"}
    assert g.dirty_paths(repo) == {"client/x.tsx"}
    rec = recorder()
    assert g.run_gate(repo, None, rec).ok and rec.calls == ["mcp", "client"]


def test_dirty_paths_covers_staged_modified_and_renames(repo):
    commit(repo, "server/src/old.ts")
    sh(repo, "mv", "server/src/old.ts", "server/src/new.ts")
    (repo / "README.md").write_text("changed")
    assert {"server/src/old.ts", "server/src/new.ts", "README.md"} <= g.dirty_paths(repo)


def test_refs_new_branch_uses_commits_not_on_any_remote(repo):
    tip = commit(repo, "reviewer-core/src/a.ts")
    o = g.outgoing_for_refs(repo, [("refs/heads/feat", tip, "refs/heads/feat", ZERO)])
    assert o.paths == {"reviewer-core/src/a.ts"} and not o.widen_all and not o.deny


def test_refs_existing_branch_uses_remote_range(repo):
    remote = sh(repo, "rev-parse", "HEAD")
    commit(repo, "client/src/a.tsx")
    tip = commit(repo, "mcp/src/b.ts")
    o = g.outgoing_for_refs(repo, [("refs/heads/main", tip, "refs/heads/main", remote)])
    assert o.paths == {"client/src/a.tsx", "mcp/src/b.ts"}


def test_refs_unknown_remote_tip_widens_to_all(repo):
    tip = commit(repo, "mcp/src/a.ts")
    o = g.outgoing_for_refs(repo, [("refs/heads/main", tip, "refs/heads/main", "1" * 40)])
    assert o.widen_all
    rec = recorder()
    g.evaluate(repo, o, set(), rec)
    assert rec.calls == list(g.ALL)


def test_refs_pushing_a_commit_that_is_not_head_is_denied(repo):
    other = commit(repo, "mcp/src/a.ts")
    commit(repo, "client/src/b.tsx")
    o = g.outgoing_for_refs(repo, [("refs/heads/x", other, "refs/heads/x", ZERO)])
    assert o.deny


def test_refs_deletion_only_and_mixed(repo):
    assert g.outgoing_for_refs(repo, [("(delete)", ZERO, "refs/heads/old", "a" * 40)]).only_deletes
    tip = commit(repo, "mcp/src/a.ts")
    mixed = g.outgoing_for_refs(repo, [("(delete)", ZERO, "refs/heads/old", "a" * 40),
                                       ("refs/heads/feat", tip, "refs/heads/feat", ZERO)])
    assert not mixed.only_deletes and mixed.paths == {"mcp/src/a.ts"}


def test_tag_push_is_evaluated_not_exempt(repo):
    tip = commit(repo, "server/src/a.ts")
    sh(repo, "tag", "-a", "v1", "-m", "v1")
    tag_obj = sh(repo, "rev-parse", "v1")
    o = g.outgoing_for_refs(repo, [("refs/tags/v1", tag_obj, "refs/tags/v1", ZERO)])
    assert o.paths == {"server/src/a.ts"} and tip


def test_too_many_commits_or_git_failure_fails_safe(repo, monkeypatch, tmp_path):
    monkeypatch.setattr(g, "MAX_COMMITS", 0)
    commit(repo, "mcp/src/a.ts")
    assert g.outgoing_unpushed(repo).widen_all
    v = g.run_gate(tmp_path / "not-a-repo", None, recorder())
    assert not v.ok and "could not determine" in v.lines[0]


# ---------- the two entry points ----------
def hook_input(cmd, cwd, tool="Bash"):
    return json.dumps({"tool_name": tool, "tool_input": {"command": cmd}, "cwd": str(cwd)})


def test_hook_ignores_non_push_and_non_bash(repo, capsys):
    rec = recorder()
    assert g.hook_mode(hook_input("git status", repo), rec) == 0
    assert g.hook_mode(hook_input("echo 'git push'", repo), rec) == 0
    assert g.hook_mode(hook_input("git push", repo, tool="Write"), rec) == 0
    assert rec.calls == []


def test_hook_allows_push_when_tests_pass(repo):
    commit(repo, "client/src/a.tsx")
    rec = recorder()
    assert g.hook_mode(hook_input("npm run build && git push origin HEAD", repo), rec) == 0
    assert rec.calls == ["client"]


def test_hook_denies_with_exit_2_when_tests_fail(repo, capsys):
    commit(repo, "client/src/a.tsx")
    rec = recorder(lambda r, s: g.SuiteResult(s.package, "fail", 1, "Tests: 1 failed (1)"))
    assert g.hook_mode(hook_input("git push", repo), rec) == 2
    assert "BLOCKED by push test gate" in capsys.readouterr().err


def test_hook_does_not_run_suites_for_dry_run_or_deletion(repo):
    commit(repo, "client/src/a.tsx")
    rec = recorder()
    assert g.hook_mode(hook_input("git push --dry-run", repo), rec) == 0
    assert g.hook_mode(hook_input("git push origin --delete old", repo), rec) == 0
    assert rec.calls == []


def test_hook_fails_closed_on_garbage_input_and_errors(repo, capsys):
    assert g.hook_mode("not json", recorder()) == 2
    commit(repo, "client/src/a.tsx")

    def boom(root, suite):
        raise RuntimeError("x")
    assert g.hook_mode(hook_input("git push", repo), boom) == 2


def test_hook_outside_a_repo_still_denies_a_push(tmp_path, monkeypatch):
    monkeypatch.delenv("CLAUDE_PROJECT_DIR", raising=False)
    assert g.hook_mode(hook_input("git push", tmp_path), recorder()) == 2


def test_git_hook_mode_uses_exact_refs_and_returns_exit_1_on_failure(repo, monkeypatch, capsys):
    tip = commit(repo, "mcp/src/a.ts")
    monkeypatch.chdir(repo)
    line = f"refs/heads/feat {tip} refs/heads/feat {ZERO}\n"
    rec = recorder()
    assert g.git_hook_mode(line, rec) == 0 and rec.calls == ["mcp"]
    bad = recorder(lambda r, s: g.SuiteResult(s.package, "timeout", None, "exceeded 600s"))
    assert g.git_hook_mode(line, bad) == 1
    assert "--no-verify" in capsys.readouterr().err
    assert g.git_hook_mode("garbage line\n", rec) == 1
    assert g.git_hook_mode(f"(delete) {ZERO} refs/heads/old {'a' * 40}\n", rec) == 0


def test_no_secret_environment_reaches_suites(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "k")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k")
    monkeypatch.setenv("GH_TOKEN", "k")
    env = g.minimal_env()
    assert set(env) <= {"PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "SHELL", "CI", "NODE_ENV", "NO_COLOR"}


def test_gate_has_no_env_bypass():
    src = Path(g.__file__).read_text()
    assert "os.environ.get(\"SKIP" not in src and "BYPASS" not in src.upper().replace("EMERGENCY BYPASS", "")
