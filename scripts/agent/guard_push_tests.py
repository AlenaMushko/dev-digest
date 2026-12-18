#!/usr/bin/env python3
"""Deterministic hard test gate before `git push` (mechanical, no LLM).

One implementation, three entry points:
  (default)    Claude Code PreToolUse hook for Bash. Reads hook JSON on stdin; when the
               command really runs a publishing `git push`, runs the unit suites of the
               affected packages. Denies with exit 2 (stderr goes back to Claude).
  --git-hook   git pre-push hook (scripts/git-hooks/pre-push). git's ref lines arrive on
               stdin, so the outgoing commits are exact. Exit 1 refuses the push.
  --check      run the gate by hand for everything that is not pushed yet. Exit 0 / 1.

Fixed, allowlisted commands only (see SUITES): vitest unit lanes of server, client,
reviewer-core and mcp. No Docker/Postgres (`*.it.test.ts`), no browser e2e, no paid
LLM evals. Nothing from the Bash command, a PR, a branch name or tool output is ever
executed: the command text is only *parsed* to decide whether it is a push.

Fail closed: a failing suite, a timeout, a missing vitest binary, a git error or any
unexpected exception denies the push. Raw test output is never printed (it can hold
secrets): only package, exit status and a sanitized vitest summary.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import signal
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable

ZERO_RX = re.compile(r"^0+$")
SHA_RX = re.compile(r"^[0-9a-f]{40}([0-9a-f]{24})?$")
SUITE_TIMEOUT_S = 600          # per package; the Claude hook timeout in settings.json must exceed 4x this
MAX_COMMITS = 300              # more outgoing commits than this -> run everything instead of diffing them
GIT_TIMEOUT_S = 60


@dataclass(frozen=True)
class Suite:
    package: str
    args: tuple[str, ...]      # appended to <package>/node_modules/.bin/vitest
    repro: str                 # fixed text shown to the human; never executed


# Allowlist. Order = run order (fast first). Same lanes as CI (TESTING.md "Suite map").
SUITES: dict[str, Suite] = {
    "reviewer-core": Suite("reviewer-core", ("run", "--passWithNoTests"),
                           "cd reviewer-core && npm test"),
    "mcp": Suite("mcp", ("run", "--passWithNoTests"), "cd mcp && npm test"),
    "server": Suite("server", ("run", "--exclude", "**/*.it.test.ts"),
                    "cd server && pnpm exec vitest run --exclude '**/*.it.test.ts'"),
    "client": Suite("client", ("run",), "cd client && pnpm test"),
}
ALL = tuple(SUITES)

# --- which packages does a changed path affect ------------------------------------------------
# Unit-test dependents: reviewer-core is consumed as TS source by server (tsconfig alias);
# the Zod contract copies feed every package (server tests also read client/src/vendor/shared).
SHARED_CONTRACTS = ("server/src/vendor/shared/", "client/src/vendor/shared/")
DEPENDENTS = {
    "server": {"server"},
    "client": {"client"},
    "reviewer-core": {"reviewer-core", "server"},
    "mcp": {"mcp"},
}
# No unit suite is affected by these (e2e = browser lane, evals = paid LLM lane, rest = prose/tooling).
IGNORED_TOP = {"e2e", "evals", "specs", ".claude", ".devdigest", ".idea", ".vscode"}
IGNORED_FILES = {"LICENSE", ".gitignore", ".emdash.json"}


def classify(path: str) -> set[str] | None:
    """Packages whose unit suites a changed path can affect; None = unknown -> run everything."""
    p = path[2:] if path.startswith("./") else path
    if not p:
        return None
    if p.startswith(SHARED_CONTRACTS):
        return set(ALL)
    top = p.split("/", 1)[0]
    if top in DEPENDENTS:
        return set(DEPENDENTS[top])        # source, package.json, lockfile, tsconfig, vitest config alike
    if p.startswith("docs/agent-prompts/"):
        return {"server"}                  # seeded into the DB by server/src/db/seed-prompts.ts
    if top in IGNORED_TOP or p in IGNORED_FILES or p.lower().endswith(".md"):
        return set()
    if top == "docs":
        return set()
    return None                            # root config, CI, scripts/check-contracts.sh, unknown -> all


def select_packages(paths: Iterable[str]) -> tuple[list[str], list[str]]:
    """-> (packages in run order, notes). Unknown paths widen to every suite."""
    chosen: set[str] = set()
    notes: list[str] = []
    for path in paths:
        hit = classify(path)
        if hit is None:
            notes.append(f"unclassified path '{_safe(path)}' -> all suites")
            return list(ALL), notes
        chosen |= hit
    return [p for p in ALL if p in chosen], notes


# --- recognising a real `git push` in a Bash command ------------------------------------------
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
RESERVED = {"{", "}", "!", "if", "then", "else", "elif", "do", "while", "until", "time", "fi", "done"}
WRAPPERS = {"env", "command", "sudo", "doas", "nohup", "exec", "nice", "ionice", "timeout", "builtin",
            "stdbuf", "xargs", "setsid"}
WRAPPER_OPT_ARGS = {
    "sudo": {"-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-r", "-t", "-U"}, "doas": {"-u", "-C"},
    "env": {"-u", "-C", "-S"}, "nice": {"-n"}, "timeout": {"-s", "-k"}, "ionice": {"-c", "-n", "-p"},
    "stdbuf": {"-i", "-o", "-e"}, "xargs": {"-I", "-n", "-P", "-L", "-d", "-s", "-E", "-a"},
}
GIT_OPT_WITH_ARG = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"}
PUSH_OPT_WITH_ARG = {"--repo", "--receive-pack", "--exec", "--push-option", "--signed"}
PUBLISH_ALL = {"--all", "--mirror", "--tags", "--follow-tags", "--branches"}
ASSIGN_RX = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
HEREDOC_RX = re.compile(r"<<(-?)\s*(['\"]?)([A-Za-z_][\w]*)\2")
SHELL_WORD_RX = re.compile(r"\b(?:ba|z|da|k)?sh\b|\beval\b|\bsource\b")
MAX_DEPTH = 6

AliasLookup = Callable[[str], str | None]


def _scan(text: str) -> tuple[list[str], list[str]]:
    """Split a shell command into simple-command strings and nested code strings.

    Quoted text stays inside its segment (so `echo 'a; git push'` is one `echo` command), `$(...)`,
    backticks and shell-interpreter heredocs yield nested code, comments and other heredoc bodies are
    dropped. Deliberately small: anything it cannot follow is handled conservatively by the caller.
    """
    segs: list[str] = []
    nested: list[str] = []
    cur: list[str] = []
    pending: list[tuple[str, bool, bool]] = []   # (delimiter, strip tabs, body is code)
    i, n = 0, len(text)

    def flush() -> None:
        if cur:
            segs.append("".join(cur))
            cur.clear()

    def balanced(start: int) -> int:             # index just past the ')' matching the '(' before start
        depth, j = 1, start
        while j < n and depth:
            c = text[j]
            if c == "\\":
                j += 2
                continue
            if c in "'\"":
                k = text.find(c, j + 1)
                j = n if k < 0 else k + 1
                continue
            depth += (c == "(") - (c == ")")
            j += 1
        return j

    while i < n:
        c = text[i]
        if c == "\\" and i + 1 < n:
            cur.append(text[i:i + 2]); i += 2
        elif c == "'":
            j = text.find("'", i + 1); j = n if j < 0 else j + 1
            cur.append(text[i:j]); i = j
        elif c == '"':
            j = i + 1
            while j < n and text[j] != '"':
                if text[j] == "\\":
                    j += 1
                elif text.startswith("$(", j):
                    end = balanced(j + 2); nested.append(text[j + 2:end - 1]); j = end - 1
                elif text[j] == "`":
                    end = text.find("`", j + 1); end = n if end < 0 else end
                    nested.append(text[j + 1:end]); j = end
                j += 1
            cur.append(text[i:j + 1]); i = j + 1
        elif text.startswith("$(", i):
            end = balanced(i + 2); nested.append(text[i + 2:end - 1]); cur.append("X"); i = end
        elif c == "`":
            end = text.find("`", i + 1); end = n if end < 0 else end
            nested.append(text[i + 1:end]); cur.append("X"); i = end + 1
        elif c == "#" and (not cur or cur[-1].isspace()):
            j = text.find("\n", i); i = n if j < 0 else j
        elif text.startswith("<<", i) and not text.startswith("<<<", i) and HEREDOC_RX.match(text, i):
            m = HEREDOC_RX.match(text, i)
            line_end = text.find("\n", i); line_end = n if line_end < 0 else line_end
            line = text[text.rfind("\n", 0, i) + 1:line_end]
            code = bool(SHELL_WORD_RX.search(line)) or bool(SHELL_WORD_RX.search("".join(cur)))
            pending.append((m.group(3), m.group(1) == "-", code))
            cur.append(" "); i = m.end()
        elif c == "\n":
            flush(); i += 1
            while pending:                         # consume heredoc bodies that start after this newline
                delim, strip_tabs, code = pending.pop(0)
                body: list[str] = []
                while i < n:
                    j = text.find("\n", i); j = n if j < 0 else j
                    ln = text[i:j]; i = min(j + 1, n)
                    if (ln.lstrip("\t") if strip_tabs else ln) == delim:
                        break
                    body.append(ln)
                if code:
                    nested.append("\n".join(body))
        elif c in ";&|()":
            flush(); i += 1
        else:
            cur.append(c); i += 1
    flush()
    return segs, nested


def _tokens(seg: str) -> list[str]:
    try:
        return shlex.split(seg, posix=True)
    except ValueError:
        return seg.split()                         # unbalanced quotes: crude but conservative


def _push_publishes(args: list[str]) -> bool:
    """True when `git push <args>` can publish something (not a dry run, not deletion-only)."""
    dry = delete = publish_all = False
    positional: list[str] = []
    k = 0
    while k < len(args):
        a = args[k]
        if a == "--":
            positional += args[k + 1:]
            break
        if a.startswith("--"):
            name = a.split("=", 1)[0]
            dry |= name == "--dry-run"
            delete |= name == "--delete"
            publish_all |= name in PUBLISH_ALL
            if name in PUSH_OPT_WITH_ARG and "=" not in a:
                k += 1
        elif a.startswith("-") and len(a) > 1:
            dry |= "n" in a[1:]
            delete |= "d" in a[1:]
            if a[1:].endswith("o"):                # -o <push-option>
                k += 1
        else:
            positional.append(a)
        k += 1
    if dry:
        return False
    if publish_all:
        return True                                # --tags / --all / --mirror are never exempt
    if delete:
        return False                               # git: with --delete every refspec is a deletion
    refs = positional[1:]                          # positional[0] is the remote
    if refs and all(r.startswith(":") for r in refs):
        return False
    return True


def _scan_tokens(tokens: list[str], depth: int, alias: AliasLookup) -> bool:
    i, n = 0, len(tokens)
    while i < n:
        t = tokens[i]
        base = os.path.basename(t)
        if ASSIGN_RX.match(t) or t in RESERVED:
            i += 1
        elif re.fullmatch(r"\d*(?:>>?|<)", t):
            i += 2                                  # `> file`: operator and its target
        elif re.match(r"^\d*[<>]", t):
            i += 1
        elif base in WRAPPERS:
            i += 1
            while i < n and tokens[i].startswith("-"):
                i += 2 if tokens[i] in WRAPPER_OPT_ARGS.get(base, ()) else 1
            if base == "timeout" and i < n and re.match(r"^\d", tokens[i]):
                i += 1
            while base == "env" and i < n and ASSIGN_RX.match(tokens[i]):
                i += 1
        else:
            break
    if i >= n:
        return False
    cmd, rest = os.path.basename(tokens[i]), tokens[i + 1:]
    if cmd == "git":
        return _git_pushes(rest, depth, alias)
    if cmd in SHELLS:                               # bash -c "git push", bash <<< "git push"
        return any(re.search(r"\s", tok) and _find_push(tok, depth + 1, alias) for tok in rest)
    if cmd == "eval":
        return _find_push(" ".join(rest), depth + 1, alias)
    return False


def _git_pushes(args: list[str], depth: int, alias: AliasLookup) -> bool:
    j, inline_alias = 0, {}
    while j < len(args) and args[j].startswith("-"):
        a = args[j]
        if a == "-c" and j + 1 < len(args):
            k, _, v = args[j + 1].partition("=")
            if k.lower().startswith("alias."):
                inline_alias[k[6:]] = v
        j += 2 if a in GIT_OPT_WITH_ARG else 1
    if j >= len(args):
        return False
    sub, tail = args[j], args[j + 1:]
    if sub == "push":
        return _push_publishes(tail)
    value = inline_alias.get(sub)
    if value is None and re.fullmatch(r"[A-Za-z0-9_-]+", sub) and depth < MAX_DEPTH:
        value = alias(sub)
    if not value:
        return False
    if value.startswith("!"):                       # shell alias: look for a push inside it
        return _find_push(value[1:] + " " + " ".join(shlex.quote(x) for x in tail), depth + 1, alias)
    words = _tokens(value)
    return bool(words) and depth < MAX_DEPTH and _git_pushes(words + tail, depth + 1, alias)


def _find_push(text: str, depth: int, alias: AliasLookup) -> bool:
    if depth > MAX_DEPTH:
        return bool(re.search(r"\bpush\b", text))   # too deep to follow: assume the worst
    segs, nested = _scan(text)
    return any(_scan_tokens(_tokens(s), depth, alias) for s in segs) or \
        any(_find_push(code, depth + 1, alias) for code in nested)


def needs_gate(command: str, alias: AliasLookup = lambda name: None) -> bool:
    """True when the Bash command contains an executable, publishing `git push`."""
    return _find_push(command, 0, alias)


def git_alias_lookup(root: Path) -> AliasLookup:
    def lookup(name: str) -> str | None:           # name is validated [A-Za-z0-9_-]+ and passed as data
        res = subprocess.run(["git", "config", "--get", f"alias.{name}"], cwd=root,
                             capture_output=True, text=True, timeout=GIT_TIMEOUT_S)
        return res.stdout.strip() or None if res.returncode == 0 else None
    return lookup


# --- outgoing change set -----------------------------------------------------------------------
class GateError(Exception):
    pass


def _git(root: Path, *args: str, stdin: str | None = None) -> str:
    try:
        res = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, input=stdin,
                             timeout=GIT_TIMEOUT_S)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise GateError(f"git {args[0]} failed to run ({type(e).__name__})") from e
    if res.returncode != 0:
        raise GateError(f"git {args[0]} exited {res.returncode}")
    return res.stdout


def _safe(text: str) -> str:
    return re.sub(r"[^\w@./\-]", "?", text)[:120]


def _paths_of_commits(root: Path, revs: list[str]) -> set[str]:
    if not revs:
        return set()
    out = _git(root, "diff-tree", "--stdin", "--no-commit-id", "--name-only", "-r", "-z", "-m", "--root",
               "--no-renames", stdin="\n".join(revs) + "\n")
    return {p for p in out.split("\0") if p}


def dirty_paths(root: Path) -> set[str]:
    """Uncommitted changes (staged, unstaged, untracked): the tests run against the working tree."""
    entries = _git(root, "status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0")
    out: set[str] = set()
    k = 0
    while k < len(entries):
        e = entries[k]
        if len(e) > 3:
            out.add(e[3:])
            if e[0] in "RC" or e[1] in "RC":
                k += 1
                if k < len(entries) and entries[k]:
                    out.add(entries[k])
        k += 1
    return out


def parse_ref_lines(text: str) -> list[tuple[str, str, str, str]]:
    refs = []
    for line in text.splitlines():
        parts = line.split()
        if not parts:
            continue
        if len(parts) != 4:
            raise GateError("unreadable ref line from git")
        refs.append((parts[0], parts[1], parts[2], parts[3]))
    return refs


@dataclass
class Outgoing:
    paths: set[str] = field(default_factory=set)
    widen_all: str | None = None       # reason the change set could not be determined -> all suites
    deny: str | None = None            # reason the pushed content cannot be verified at all
    only_deletes: bool = False


def outgoing_for_refs(root: Path, refs: list[tuple[str, str, str, str]]) -> Outgoing:
    out = Outgoing()
    live = [r for r in refs if not ZERO_RX.match(r[1])]
    if refs and not live:
        out.only_deletes = True
        return out
    head = _git(root, "rev-parse", "--verify", "HEAD^{commit}").strip()
    for _local_ref, local_sha, _remote_ref, remote_sha in live:
        if not SHA_RX.match(local_sha) or not SHA_RX.match(remote_sha):
            out.widen_all = "unexpected ref line from git"
            return out
        tip = _git(root, "rev-parse", "--verify", f"{local_sha}^{{commit}}").strip()
        if ZERO_RX.match(remote_sha):
            revs = _git(root, "rev-list", tip, "--not", "--remotes").split()
        else:
            try:
                _git(root, "cat-file", "-e", f"{remote_sha}^{{commit}}")
            except GateError:
                out.widen_all = "remote tip is not present locally"
                return out
            revs = _git(root, "rev-list", f"{remote_sha}..{tip}").split()
        if len(revs) > MAX_COMMITS:
            out.widen_all = f"more than {MAX_COMMITS} outgoing commits"
            return out
        if revs and tip != head:
            out.deny = ("the pushed commit is not the checked-out HEAD, so the working tree cannot be "
                        "tested for it; check out the branch you push, then push again")
            return out
        out.paths |= _paths_of_commits(root, revs)
    return out


def outgoing_unpushed(root: Path) -> Outgoing:
    """Superset used when exact refs are unknown (Claude hook, --check): every unpushed local commit."""
    out = Outgoing()
    revs = _git(root, "rev-list", "HEAD", "--branches", "--not", "--remotes").split()
    if len(revs) > MAX_COMMITS:
        out.widen_all = f"more than {MAX_COMMITS} unpushed commits (or no remote-tracking refs)"
        return out
    out.paths = _paths_of_commits(root, revs)
    return out


# --- running the allowlisted suites ------------------------------------------------------------
ANSI_RX = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
SUMMARY_RX = re.compile(r"^\s*(Test Files|Tests)\s+([\d\s|a-z()]+?)\s*$")
FAIL_RX = re.compile(r"^\s*FAIL\s+([\w@./\-\[\]]+)")


@dataclass
class SuiteResult:
    package: str
    status: str                 # pass | fail | timeout | error
    exit_code: int | None = None
    detail: str = ""


def minimal_env() -> dict[str, str]:
    """No API keys, tokens or DB URLs: only what node/vitest need to start."""
    keep = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "SHELL") if k in os.environ}
    return {**keep, "CI": "1", "NODE_ENV": "test", "NO_COLOR": "1"}


def sanitize_summary(output: str) -> str:
    """Only vitest's own counters and relative test-file paths survive; everything else is dropped."""
    clean = ANSI_RX.sub("", output)[-200_000:]
    parts: list[str] = []
    files: list[str] = []
    for line in clean.splitlines():
        m = SUMMARY_RX.match(line)
        if m:
            parts.append(f"{m.group(1)}: {' '.join(m.group(2).split())}")
            continue
        f = FAIL_RX.match(line)
        if f and ".." not in f.group(1) and not f.group(1).startswith("/") and f.group(1) not in files:
            files.append(f.group(1))
    if files:
        parts.append("failed files: " + ", ".join(files[:5]) + (f" (+{len(files) - 5} more)" if len(files) > 5 else ""))
    return "; ".join(parts)


def run_suite(root: Path, suite: Suite) -> SuiteResult:
    """Run one fixed vitest lane: argv array, shell=False, minimal env, own process group, timeout."""
    vitest = root / suite.package / "node_modules" / ".bin" / "vitest"
    if not vitest.is_file():
        return SuiteResult(suite.package, "error", None, "vitest not installed (install deps in the package)")
    try:
        proc = subprocess.Popen([str(vitest), *suite.args], cwd=root / suite.package, env=minimal_env(),
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, errors="replace", start_new_session=True, shell=False)
    except OSError as e:
        return SuiteResult(suite.package, "error", None, f"could not start ({type(e).__name__})")
    try:
        output, _ = proc.communicate(timeout=SUITE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            proc.kill()
        proc.communicate()
        return SuiteResult(suite.package, "timeout", None, f"exceeded {SUITE_TIMEOUT_S}s")
    except Exception as e:  # noqa: BLE001 - fail closed on anything unexpected
        return SuiteResult(suite.package, "error", None, f"execution error ({type(e).__name__})")
    status = "pass" if proc.returncode == 0 else "fail"
    return SuiteResult(suite.package, status, proc.returncode, sanitize_summary(output or ""))


# --- the gate ----------------------------------------------------------------------------------
@dataclass
class Verdict:
    ok: bool
    lines: list[str]


Runner = Callable[[Path, Suite], SuiteResult]


def evaluate(root: Path, out: Outgoing, extra_paths: set[str], runner: Runner = run_suite) -> Verdict:
    if out.only_deletes:
        return Verdict(True, ["push test gate: deletion-only push, nothing to test"])
    if out.deny:
        return Verdict(False, [f"BLOCKED by push test gate: {out.deny}"])
    notes: list[str] = []
    if out.widen_all:
        packages, notes = list(ALL), [f"cannot determine changed packages ({out.widen_all}) -> all suites"]
    else:
        packages, notes = select_packages(out.paths | extra_paths)
    if not packages:
        return Verdict(True, ["push test gate: no unit-tested package is affected, nothing to run"])
    results: list[SuiteResult] = []
    for pkg in packages:
        try:
            results.append(runner(root, SUITES[pkg]))
        except Exception as e:  # noqa: BLE001 - a crashing runner must still deny
            results.append(SuiteResult(pkg, "error", None, f"gate error ({type(e).__name__})"))
    bad = [r for r in results if r.status != "pass"]
    lines = [f"  {r.package}: {r.status.upper()}" + (f" (exit {r.exit_code})" if r.exit_code is not None else "")
             + (f" - {r.detail}" if r.detail else "") for r in results]
    head = f"push test gate: unit suites {', '.join(packages)}"
    if extra_paths:
        notes.append(f"{len(extra_paths)} uncommitted file(s) also considered; tests run on the working tree")
    if not bad:
        return Verdict(True, [head + " passed", *lines, *notes])
    repro = ["Re-run locally (output is not shown here, it may contain secrets):"] + \
            [f"  {SUITES[r.package].repro}" for r in bad]
    return Verdict(False, ["BLOCKED by push test gate: " + head + " did not pass", *lines, *notes, *repro,
                           "Fix the failing tests and push again."])


def run_gate(root: Path, refs: list[tuple[str, str, str, str]] | None, runner: Runner = run_suite) -> Verdict:
    """refs=None -> exact refs unknown (Claude hook / --check): use every unpushed commit."""
    try:
        out = outgoing_for_refs(root, refs) if refs else outgoing_unpushed(root)
        try:
            extra = dirty_paths(root)
        except GateError:
            out.widen_all = out.widen_all or "git status failed"
            extra = set()
        return evaluate(root, out, extra, runner)
    except Exception as e:  # noqa: BLE001
        return Verdict(False, [f"BLOCKED by push test gate: could not determine what is pushed ({_safe(str(e))})"])


def project_root(cwd: str | None) -> Path:
    start = cwd or os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()
    return Path(_git(Path(start), "rev-parse", "--show-toplevel").strip())


def err(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def hook_mode(stdin_text: str, runner: Runner = run_suite) -> int:
    try:
        data = json.loads(stdin_text)
        if not isinstance(data, dict):
            raise ValueError("not an object")
    except Exception:  # noqa: BLE001
        err("BLOCKED by push test gate: unreadable hook input (failing closed)")
        return 2
    if data.get("tool_name") != "Bash":
        return 0
    cmd = (data.get("tool_input") or {}).get("command", "")
    if not isinstance(cmd, str):
        return 0
    try:
        root = project_root(data.get("cwd"))
        gated = needs_gate(cmd, git_alias_lookup(root))
    except Exception:  # noqa: BLE001 - parser/git trouble: deny only if it smells like a push
        gated = bool(re.search(r"\bpush\b", cmd))
        root = None
    if not gated:
        return 0
    try:
        root = root or project_root(data.get("cwd"))
        verdict = run_gate(root, None, runner)
    except Exception as e:  # noqa: BLE001
        verdict = Verdict(False, [f"BLOCKED by push test gate: unexpected error ({type(e).__name__})"])
    if verdict.ok:
        return 0
    err("\n".join(verdict.lines))
    return 2


def git_hook_mode(stdin_text: str, runner: Runner = run_suite) -> int:
    try:
        refs = parse_ref_lines(stdin_text)
        root = project_root(None)
    except Exception as e:  # noqa: BLE001
        err(f"BLOCKED by push test gate: {_safe(str(e))}")
        return 1
    verdict = run_gate(root, refs or None, runner)
    err("\n".join(verdict.lines))
    if not verdict.ok:
        err("(emergency bypass for humans only: git push --no-verify; the Claude Code hook still applies)")
    return 0 if verdict.ok else 1


def main(argv: list[str]) -> int:
    stdin_text = "" if sys.stdin.isatty() else sys.stdin.read()
    if "--git-hook" in argv:
        return git_hook_mode(stdin_text)
    if "--check" in argv:
        try:
            verdict = run_gate(project_root(None), None)
        except Exception as e:  # noqa: BLE001
            verdict = Verdict(False, [f"BLOCKED by push test gate: {_safe(str(e))}"])
        err("\n".join(verdict.lines))
        return 0 if verdict.ok else 1
    return hook_mode(stdin_text)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SystemExit:
        raise
    except BaseException:  # noqa: BLE001 - any crash must deny (only exit 2 blocks a Claude hook)
        err("BLOCKED by push test gate: internal error (failing closed)")
        sys.exit(2 if "--git-hook" not in sys.argv and "--check" not in sys.argv else 1)
