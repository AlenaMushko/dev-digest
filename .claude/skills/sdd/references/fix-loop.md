# Fix loop (phase 7)

Entry: phase 6 produced findings from `architecture-reviewer` and `plan-verifier` on state `final`. No findings
(all PASS/ALL_PASS, no CRITICAL/WARNING) ⇒ skip to phase 8.

## Round procedure (R = 1, 2)
1. **Triage.** Merge both reports into one table (`assets/triage-table.md`). Verify each CRITICAL has `file:line`
   evidence (reviewer `verified` flag); unverifiable → mark `uncertain`, never auto-FIX.
   Classes: legacy (pre-existing) → SKIP · needs SPEC/PLAN/locked-test change → ESCALATE · else by severity.
   plan-verifier verdicts map to severity: `FAIL` / `UNVERIFIED` on an AC or task → CRITICAL; `PARTIAL` → WARNING.
2. **STOP 3.** Show the table, wait for the user's selection. Nothing is fixed without it. In round 2 stop only
   if the re-review produced new findings; findings already decided in round 1 are not asked again. Unselected WARNINGs are
   recorded as deferred; SUGGESTIONs go to the report's backlog.
3. **Fix tasks.** One task per cluster of selected findings, grouped by track; `Files owned` = the files in the
   findings (+ their own unit tests) — locked tests stay read-only; apply the same non-overlap rule as `waves.md`.
   Task text = finding ids + claim + proposed fix, nothing else (no new features). Fresh implementer per task.
4. **Incremental check.** `snapshot take --label fix<R>` → `verify run --label fix<R> --base <prev>` (full reuse of
   unchanged results) → `acceptance run` for sections touched → `lock_tests.py verify`.
   Check failure ⇒ same failure rule as `waves.md` (same signature twice ⇒ stop).
5. **Incremental re-review.** Only `architecture-reviewer` and/or `plan-verifier` whose findings were fixed, again
   in parallel and independent; prompt = state before/after, the fixed finding ids, `snapshot diff` artifact; they
   re-check **the changed findings and files touched by the fix**, and flag regressions in them. No full re-review.
   `evidence.py record-arch` for the new verdict.
6. **Exit test:** no open CRITICAL, and every WARNING has a decision (fixed / deferred by the user). → phase 8.

## Limits
- **2 rounds.** After round 2 with an open CRITICAL (or any new CRITICAL introduced by a fix):
  **one escalation**, once per run: stop and tell the user exactly what is open, why it was not closed, and your
  recommendation (continue one more round / change plan or spec / accept and defer). Only an explicit "continue"
  grants one extra round (R=3); after it, an open CRITICAL always ends the run as BLOCKED — no further escalation.
  Record `escalations_used: 1` in the state.
- A finding that **returns** (same file + rule after being "fixed") is a symptom, not a typo: stop at once with
  the explanation (usually a plan or spec gap) instead of starting the next round.
- A fix that makes a previously green AC red is a regression: revert nothing yourself, report it in the stop.
- Never fix: legacy findings, items outside the selection, anything requiring an approved SPEC/PLAN/locked test to change.

## Output of the loop
Per round: table, selection, fix summary, new state id, re-review verdicts. Final: counts fixed / deferred /
backlog / escalated, so phase 8 can put them into the report and `INSIGHTS.md` candidates.
