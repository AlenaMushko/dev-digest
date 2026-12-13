# Eval Pipeline — final verification report

- Verified state: `6243064ca771.47c5e7df.b762692c` on `homework-6-evals` (PR #16, base `lab-6-evals-ci`, date 2026-12-13, working tree clean)
- Spec: `specs/eval-pipeline/spec.md` · Plan: `specs/eval-pipeline/plan.md` (both match their approval, `specs.py verify` OK)
- Verifier: `plan-verifier` agent. Status: **GAPS_FOUND**, 0 critical. PASS 84 · PARTIAL 3 · FAIL 1 · UNVERIFIED 3
- Architecture review (`architecture-reviewer`): PASS_WITH_WARNINGS, 0 CRITICAL (see below)

## Central verification (`verify.py`, label `final`, `--no-reuse`)
| Check | Result |
|---|---|
| contracts (server/client copies) | PASS |
| typecheck server / client / reviewer-core / mcp | PASS (0 errors each) |
| unit server | PASS, 1245 tests / 111 files |
| unit client | PASS, 844 tests / 128 files |
| unit reviewer-core | PASS, 179 tests / 10 files |
| unit mcp | PASS, 174 tests / 13 files |
| locked tests | PASS, 20 files intact |
| acceptance.py (T1–T15) | see "Runner artefacts" |

Not run: `.it.test.ts` lane in this gate (the stored earlier run has `eval-db.it`, `eval-routes.it` results), browser runtime, paid LLM calls.

## Architecture review summary
- FIXED: H-1, H-2, M-1 (AC-48 notice), M-2, M-4, M-6 (AC-41), L-1.
- DEFERRED by the user: M-3, M-5, M-7, M-8, L-2, L-7. L-5 still present. L-3, L-4, L-6 not re-checked.
- N1 WARNING: `EvalCaseModal.tsx:6` runtime value import of `ExpectationSchema` from `@devdigest/shared` (client rule C2). `next.config.mjs:42-48` now maps `.js` to `.ts`; confirm with `next build` or use a local validator.
- N2 SUGGESTION: `server/scripts/eval-sensitivity.ts:115-116` no-op `catch (err) { throw err; }`.
- N3 SUGGESTION: application layer imports pure `parseUnifiedDiff` from `src/adapters/git` (leave).

## Not PASS
| Item | Status | Gap |
|---|---|---|
| T15.A3 | FAIL | `specs/eval-pipeline/evidence/compare-runs.png` missing (manual screenshot of Compare runs modal, baseline vs bad) |
| T15.A4 | UNVERIFIED | demo video / link missing (manual) |
| AC-46 | UNVERIFIED | `verify:l06` is defined and its unit lane passed, but no green `verify:l06` log is recorded or pasted in the PR description |
| AC-44 | PARTIAL | script and 15 tests pass; throw-away agent `d8e68e20…` not yet deleted (plan T15 step 5, only after evidence) |
| AC-17 | PARTIAL | freeze not in one transaction (M-5, deferred by the user) |
| AC-30 | PARTIAL | help text shows 7 of 11 limits (accepted in the implementation review) |

## Runner artefacts (judged by the verifier, all PASS)
- T11.A1–A3, T12.A1–A3, T13.A1: runner could not resolve client test file names; files exist and AC tags are present; client unit PASS.
- T11.A4, T12.A4, T13.A2: grep expected 0, matches are only comments and test titles.
- T3.A3, T4.A4, T7.A7: unparseable placeholder lines; same regexes run by hand return 0 matches.
- T3.A5, T14.A4, T14.A5: trailing prose broke the parser; named tests pass.
- T1.A6: migration `0018_simple_jack_power.sql` guard (lines 1–6) precedes the first DROP (line 29).

## Sensitivity evidence (AC-45, T15.A2: PASS)
| Variant | Recall | Precision | Grounding | Config | Dataset |
|---|---|---|---|---|---|
| baseline | 83.3% | 100% | 100% | a4edc44d | e456fc6a |
| changed | 50% | 75% | 100% | a7477a31 | e456fc6a |
| bad | 66.7% | 50% | 100% | 4f8bd1ac | e456fc6a |

Same dataset hash, different config hashes, bad prompt below baseline on recall and precision. Model `deepseek/deepseek-v4-flash`, 9 cases.

## Tasks and AC
- T1–T14: PASS. T15: FAIL (screenshot) / UNVERIFIED (demo); report and sensitivity pass.
- AC-1..AC-51: all PASS except AC-17, AC-30, AC-44 (PARTIAL) and AC-46 (UNVERIFIED).
- Locked tests, approval, contract copies, non-goals (no Promote / Run on save / Run all agents / LLM judge): PASS.

## Overall: GAPS_FOUND
Mandatory before delivery (manual evidence): 1) `compare-runs.png`; 2) demo video or link; 3) green `verify:l06` log in the PR description. After the evidence: delete the throw-away agent with `pnpm eval:sensitivity --cleanup d8e68e20-7dee-493d-9fe0-6ec4a79579f6`.
Optional: confirm N1 with `next build`, remove N2, close M-5 / full AC-30 text / M-8 / M-7.
