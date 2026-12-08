"""Tests for scripts/agent/session_report.py on synthetic transcripts (deterministic, no LLM)."""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import session_report as sr  # noqa: E402


def usage(i, o, cw=0, cr=0):
    return {"input_tokens": i, "output_tokens": o, "cache_creation_input_tokens": cw, "cache_read_input_tokens": cr}


def assistant(mid, ts, u, blocks, model="claude-sonnet-5-5"):
    return {"type": "assistant", "timestamp": ts, "message": {"id": mid, "model": model, "usage": u, "content": blocks}}


def tool(name, tid, **inp):
    return {"type": "tool_use", "id": tid, "name": name, "input": inp}


def write(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")


def make_session(tmp_path, launches):
    """launches: list of (agent_id, subagent_type, description, rows). Returns the main transcript path."""
    main_rows = [{"type": "user", "timestamp": "2026-01-01T10:00:00Z", "message": {"role": "user", "content": "go"}}]
    for i, (aid, st, desc, rows) in enumerate(launches):
        tid = f"toolu_{i}"
        main_rows.append(assistant(f"m{i}", f"2026-01-01T10:0{i}:00Z", usage(10, 5, 100, 1000),
                                   [tool("Agent", tid, description=desc, subagent_type=st)]))
        main_rows.append({"type": "user", "toolUseResult": {"agentId": aid, "status": "completed"},
                          "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "content": "ok"}]}})
        write(tmp_path / "sess" / "subagents" / f"agent-{aid}.jsonl", rows)
    main = tmp_path / "sess.jsonl"
    write(main, main_rows)
    return main


def build(main):
    return sr.build(main, {"tariffs": []}, None)


def test_tokens_dedup_and_launch_order(tmp_path):
    rows = [
        assistant("a1", "2026-01-01T10:00:00Z", usage(1, 10, 50, 500), [tool("Read", "r1", file_path="/x/a.md")]),
        assistant("a1", "2026-01-01T10:00:01Z", usage(1, 12, 50, 500), [tool("Read", "r1", file_path="/x/a.md")]),  # same id → last wins
        assistant("a2", "2026-01-01T10:02:00Z", usage(2, 20, 0, 700), [{"type": "text", "text": "done"}]),
    ]
    main = make_session(tmp_path, [("aaa", "implementer-backend", "T1", rows), ("bbb", "test-writer", "T2", rows[:1])])
    d = build(main)
    assert [a["subagent_type"] for a in d["agents"]] == ["implementer-backend", "test-writer"]
    a = d["agents"][0]
    assert a["raw"]["output_tokens"] == 32 and a["raw"]["turns"] == 2
    assert a["new_tokens"] == 1 + 12 + 50 + 2 + 20 + 0
    assert a["raw"]["cache_read_input_tokens"] == 1200
    assert a["raw"]["tool_calls"] == 1  # tool_use dedup by id
    assert sr.by_role(d["agents"])["implementer-backend"]["runs"] == 1


def test_duplicate_reads_across_agents(tmp_path):
    def reader(p):
        return [assistant("x", "2026-01-01T10:00:00Z", usage(1, 1), [tool("Read", "r", file_path=p)])]

    main = make_session(tmp_path, [("a", "researcher", "A", reader("/f.ts")), ("b", "researcher", "B", reader("/f.ts")),
                                   ("c", "researcher", "C", reader("/only-once.ts"))])
    dup = sr.duplicate_reads(build(main))
    assert [t["path"] for t in dup["top"]] == ["/f.ts"]


def test_flags_repeat_overlap_contract_and_missing_transcript(tmp_path):
    def editor(path):
        return [assistant("e", "2026-01-01T10:00:00Z", usage(1, 1), [tool("Edit", "t", file_path=path)]),
                assistant("e2", "2026-01-01T10:05:00Z", usage(1, 1), [{"type": "text", "text": "x"}])]

    main = make_session(tmp_path, [("a", "implementer-ui", "same", editor("/src/a.ts")), ("b", "implementer-ui", "same", editor("/src/a.ts")),
                                   ("c", "plan-verifier", "V", [assistant("v", "2026-01-01T11:00:00Z", usage(1, 1), [tool("Bash", "b1", command="ls")])])])
    (tmp_path / "sess" / "subagents" / "agent-b.jsonl").unlink()  # transcript lost → no_result
    kinds = {f["flag"] for f in sr.flags(build(main)["agents"])}
    assert {"repeated_launch", "no_result", "tool_outside_contract"} <= kinds  # plan-verifier has no Bash


def test_file_overlap_and_turn_limit(tmp_path):
    def run(path, n):
        rows = [assistant(f"m{i}", f"2026-01-01T10:0{i}:00Z", usage(1, 1), [tool("Edit", f"t{i}", file_path=path)]) for i in range(n)]
        return rows

    main = make_session(tmp_path, [("a", "implementer-backend", "A", run("/s/x.ts", 3)), ("b", "implementer-ui", "B", run("/s/x.ts", 3))])
    fl = sr.flags(build(main)["agents"])
    assert any(f["flag"] == "file_overlap" for f in fl)
    # maxTurns for implementer-backend is 60 → 3 turns is not a turn_limit flag
    assert not any(f["flag"] == "turn_limit" for f in fl)


def test_expensive_model_flag(tmp_path):
    rows = [assistant("m", "2026-01-01T10:00:00Z", usage(1, 1), [{"type": "text", "text": "x"}], model="claude-opus-5-5")]
    main = make_session(tmp_path, [("a", "implementer-backend", "A", rows)])  # defined model: sonnet
    assert any(f["flag"] == "expensive_model" for f in sr.flags(build(main)["agents"]))


def test_verification_counts_fix_rounds(tmp_path):
    final = [assistant("v", "2026-01-01T10:00:00Z", usage(1, 1), [{"type": "text", "text": "AC-1 PASS, AC-2 FAIL, AC-3 PASS"}])]
    main = make_session(tmp_path, [("a", "plan-verifier", "V1", final), ("b", "plan-verifier", "V2", final)])
    v = sr.verification(build(main)["agents"])
    assert v["plan_verifier_runs"] == 2 and v["fix_rounds"] == 1
    assert v["last_verifier_verdict_words(heuristic)"] == {"PASS": 2, "FAIL": 1}


def test_resolve_session_uses_latest_and_reports_missing(tmp_path):
    (tmp_path / "old.jsonl").write_text("{}")
    new = tmp_path / "new.jsonl"
    new.write_text("{}")
    import os
    os.utime(tmp_path / "old.jsonl", (1, 1))
    assert sr.resolve_session(None, tmp_path) == new
    try:
        sr.resolve_session("nope", tmp_path)
    except SystemExit as e:
        assert "not found" in str(e)
    else:
        raise AssertionError("expected SystemExit")


def test_repeated_streamed_tool_use_is_counted_once(tmp_path):
    row = assistant("x", "2026-01-01T10:00:00Z", usage(1, 1), [tool("Read", "same-id", file_path="/f.ts")])
    main = make_session(tmp_path, [("a", "researcher", "A", [row, row])])  # the same message streamed on two lines
    a = build(main)["agents"][0]
    assert a["reads"] == ["/f.ts"] and sum(a["tool_names"].values()) == a["raw"]["tool_calls"] == 1


def test_final_report_comes_from_subagent_handback_and_ac_formats(tmp_path):
    rows = [assistant("h", "2026-01-01T10:00:00Z", usage(1, 1), [tool("SubagentHandback", "hb", message="RESULT status: OK, AC-1 PASS")])]
    main = make_session(tmp_path, [("a", "plan-verifier", "V", rows)])
    d = build(main)
    assert d["agents"][0]["digest"]["final"].startswith("RESULT status: OK")
    assert not any(f["flag"] == "tool_outside_contract" for f in sr.flags(d["agents"]))
    fd = tmp_path / "feat" / "spec"
    fd.mkdir(parents=True)
    (fd / "SPEC.md").write_text("- AC-1 (US-1). WHEN x\n- **AC-2** (US-1) WHEN y\n| EC-1 | covers | AC-1, AC-2 |\n")
    assert sr.build(main, {"tariffs": []}, fd.parent)["spec_acs"] == 2


def test_brief_verdict_and_markdown_skeleton_written(tmp_path, capsys):
    import types
    ok = [assistant("a", "2026-01-01T10:00:00Z", usage(1, 1), [{"type": "text", "text": "x"}])]
    main = make_session(tmp_path, [("a", "doc-writer", "D", ok)])
    out = tmp_path / "out"
    args = types.SimpleNamespace(project_dir=str(tmp_path), session=str(main), feature="t", out=str(out), feature_dir=None,
                                 tariffs=str(tmp_path / "none.json"), brief=True)
    assert sr.cmd_report(args) == 0
    assert capsys.readouterr().out.startswith("CLEAN:")
    assert (out / "retro.md").read_text().startswith("# Workflow retro") and (out / "retro.json").is_file()


def test_existing_analysis_is_never_overwritten(tmp_path):
    import types
    ok = [assistant("a", "2026-01-01T10:00:00Z", usage(1, 1), [{"type": "text", "text": "x"}])]
    main = make_session(tmp_path, [("a", "doc-writer", "D", ok)])
    out = tmp_path / "out"
    out.mkdir()
    (out / "retro.md").write_text("# mine\n\n## Interpretation\nkeep me\n")
    args = types.SimpleNamespace(project_dir=str(tmp_path), session=str(main), feature="t", out=str(out), feature_dir=None,
                                 tariffs=str(tmp_path / "none.json"), brief=False)
    sr.cmd_report(args)
    assert "keep me" in (out / "retro.md").read_text() and (out / "retro.tables.md").is_file()


def test_brief_says_already_analysed(tmp_path, capsys):
    import types
    ok = [assistant("a", "2026-01-01T10:00:00Z", usage(1, 1), [{"type": "text", "text": "x"}])]
    main = make_session(tmp_path, [("a", "doc-writer", "D", ok)])
    out = tmp_path / "out"
    out.mkdir()
    (out / "retro.md").write_text("## Interpretation\nx\n")
    args = types.SimpleNamespace(project_dir=str(tmp_path), session=str(main), feature="t", out=str(out), feature_dir=None,
                                 tariffs=str(tmp_path / "none.json"), brief=True)
    sr.cmd_report(args)
    assert capsys.readouterr().out.startswith("ALREADY_ANALYSED:")
