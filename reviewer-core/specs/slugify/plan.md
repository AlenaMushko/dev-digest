# Plan: slugify helper in reviewer-core
Plan for: F001
Spec: reviewer-core/specs/F001-slugify/spec/SPEC.md
Created: 2026-12-07
Status: approved
Mode: lite — one package (`reviewer-core`), 3 files (`src/slugify.ts` NEW, `src/index.ts` one export block, `test/slugify.test.ts` NEW), no contract / migration, no path in `scripts/agent/security-critical.json` (it lists `prompt.ts`, `grounding.ts`, `intent/**` only), one track (backend).
Execution: single-agent — (a) independent tracks: no (one backend track, one package); (b) more than 6 tasks: no (2 tasks); (c) wall-clock over tokens: not relevant. (a) and (b) fail, so single-agent.
Arch plan review: not required — no new layer or port, no contract / migration, no security-critical path, one package; the change is a leaf function file with 0 imports plus one additive line in the public entry. The per-wave architecture-reviewer (G5) still runs.

## Goal
Add a pure, dependency-free `slugify(s: string): string` in the flat file `reviewer-core/src/slugify.ts` and export it from `reviewer-core/src/index.ts`, so engine and server code get one shared free-text → slug normaliser (spec G1–G4, US-1, US-2). Behaviour is proven by one locked unit test file `reviewer-core/test/slugify.test.ts` (spec G5, Verification table).

## Non-goals
- Everything in the spec's Non-goals (no dependency, no subfolder, no change to existing exports, no transliteration, no length cap, no removal of other characters, no runtime type guard, no callers in `server/` / `client/` / `mcp/`).
- No README / docs edits inside this plan (see Follow-ups).

## Requirements review
- AC-7 example — spec §Acceptance criteria line 58 — the spec file does contain a real U+00A0 between `a` and `b` (verified with a grep for `\x{00A0}`), but it renders as a plain space. Decision: the locked test writes the input as the escape `'a b'`, never as a literal character, so an editor or formatter cannot silently turn it into U+0020 and make the test pass for the wrong reason.
- NFR-3 timing (1,000,000 chars < 100 ms on the CI runner) — spec §Non-functional requirements — NFRs have no row in the Verification table. Labelled assumption: it is proven by one test named with `NFR-3` in the locked file (same lane as the ACs), measuring a single call with `performance.now()` after one warm-up call on a short string; budget exactly 100 ms as the spec states (no extra margin invented).
- EC-1 example `" - "` → `''` is not repeated in any AC example (AC-5 lists `"-_-"`, `" _foo- "`). Labelled assumption: the AC-5 test also asserts EC-1's `" - "`; EC-2 `"a -_ b"` goes into the AC-3 test; EC-7 (`/`, `.`, emoji, `<`) goes into the AC-6 test. All are inside the spec's own edge-case table, so this is no scope growth.
- No gaps, contradictions or id-less criteria found otherwise: G2/G3 agree with AC-3/AC-4/AC-5; every AC-1..AC-8 has a unit row in the Verification table.

## Global constraints
- No contract change: `server/src/vendor/shared` and `client/src/vendor/shared` are not touched; `scripts/check-contracts.sh` unaffected.
- Commands run from inside `reviewer-core/` with npm, always through `scripts/agent/with-env.sh` (e.g. `cd reviewer-core && ../scripts/agent/with-env.sh npm run typecheck`).
- `reviewer-core` is pure (`reviewer-core/AGENTS.md` §Conventions): `src/slugify.ts` has 0 `import` lines (NFR-1), no I/O, no module-level mutable state, `toLowerCase` only (NFR-2).
- Relative ESM imports/exports use the `.js` suffix, as every line of `reviewer-core/src/index.ts:15-107` does.
- Editing `reviewer-core/` also triggers `server-unit` CI; the server type-checks against `../reviewer-core/src` (`TESTING.md:98-99`, NFR-4), so `typecheck server` is part of the final acceptance.
- Untrusted-input handling is fixed by spec §Untrusted inputs: map characters only, never evaluate input, no logging, linear-time regex (single quantified character class, no nested or adjacent unbounded runs), output not HTML-escaped. These become T2 acceptance lines.

## Interfaces
- `slugify(s: string): string` — NEW, `reviewer-core/src/slugify.ts`, named export — stubbed in T1 (body `throw new Error('NOT_IMPLEMENTED')`), implemented in T2, consumed by the locked test.
- `export { slugify } from './slugify.js';` — NEW block appended to existing `reviewer-core/src/index.ts` (after line 107, the `OpenRouterProvider` export), preceded by the comment `// Text helpers: free text → lowercase dash-separated slug.` — added in T1, consumed by the locked test (AC-8). Existing export blocks stay byte-identical (NFR-4).

## Locked acceptance tests
| Test file (NEW) | Covers (AC ids) | Lane (unit / it / client) | Needs stubs from |
|---|---|---|---|
| `reviewer-core/test/slugify.test.ts` | AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8 (+ NFR-3 budget test) | unit (reviewer-core `npm test`, CI `reviewer-core.yml`) | T1 (`slugify` in `src/slugify.ts` and its re-export in `src/index.ts`) |

Rules for the test-writer (so the RED check fails for the right reason and the gate can select each case):
- One `it` per AC; the test name starts with the AC id (`"AC-1 lowercases ..."`, … `"AC-8 ..."`), plus one `it` whose name starts with `"NFR-3"`. `acceptance.py` selects with `-t '\bAC-n\b'`.
- AC-1..AC-7 and NFR-3 import `slugify` from `../src/slugify.js`; AC-8 imports it from `../src/index.js` (spec Verification row AC-8) and asserts `slugify(' Hello  World ')` is `'hello-world'`.
- Each AC test asserts every example of its AC in the spec verbatim (inputs and outputs), plus: AC-3 also `"a -_ b"` (EC-2); AC-5 also `" - "` (EC-1); AC-6 also one input with `/`, `.`, an emoji and `<` kept as-is (EC-7); AC-7 uses `'a b'` (escape, see Requirements review).
- NFR-3: input `'A b_'.repeat(250_000)` (1,000,000 chars), one warm-up call on a short string first, then assert the single timed call takes `< 100` ms and the result is a string.
- RED state after T1: every test fails with `NOT_IMPLEMENTED` thrown by the stub (no import or type error).

## Waves (single-agent: ordered list)
| Wave | Tasks | Depends on |
|---|---|---|
| 0 | T1 (stub + export), then test-writer writes and locks `reviewer-core/test/slugify.test.ts` (G3 RED) | — |
| 1 | T2 (implementation) | T1, locked test |

## Tasks
### T1 — Stub `slugify` and export it from the public entry
- **Track:** backend · **Wave:** 0 · **Depends on:** —
- **Goal:** Create the `slugify` stub with its final signature and re-export it from `src/index.ts`, so the locked test compiles and fails on `NOT_IMPLEMENTED`.
- **Covers:** — (Wave 0 scaffolding for the locked test)
- **Files owned:** create: `reviewer-core/src/slugify.ts` · modify: `reviewer-core/src/index.ts`
- **Read-only context:** `reviewer-core/src/index.ts:97-107` (last export blocks, comment style, `.js` suffix)
- **Steps:**
  1. Create `reviewer-core/src/slugify.ts` with a short JSDoc (one line: pure free-text → slug normaliser, see spec F001) and the named export `slugify(s: string): string` whose body is `throw new Error('NOT_IMPLEMENTED')`. No `import` lines.
  2. Append to `reviewer-core/src/index.ts`, after the `OpenRouterProvider` export (line 107), one blank line, the comment `// Text helpers: free text → lowercase dash-separated slug.` and `export { slugify } from './slugify.js';`. Change nothing else in the file.
  3. Run the package typecheck.
- **Insights to read:** —
- **Skills:** — (placement is fixed by spec G1 and the user's extra requirement; no layer decision to make)
- **Risk:** low — additive export of a stub; no behaviour yet.
- **Acceptance (typed, ids `T<n>.A<k>`, parsed by scripts/agent/acceptance.py):**
  - [T1.A1] file: `reviewer-core/src/slugify.ts` exists
  - [T1.A2] grep: `^export \{ slugify \} from '\./slugify\.js';$` in `reviewer-core/src/index.ts` expect =1
  - [T1.A3] cmd: typecheck reviewer-core
- **Verify (local, targeted):** `cd reviewer-core && ../scripts/agent/with-env.sh npm run typecheck`

### T2 — Implement `slugify`
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** Replace the stub body with the pure, linear-time normalisation so every locked test passes.
- **Covers:** AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, NFR-1, NFR-2, NFR-3, NFR-4
- **Files owned:** modify: `reviewer-core/src/slugify.ts` · unit tests (free): none (all behaviour is asserted by the locked file)
- **Read-only context:** `reviewer-core/test/slugify.test.ts` (locked, never edit), `reviewer-core/specs/F001-slugify/spec/SPEC.md` §Acceptance criteria, §Non-functional requirements
- **Steps:**
  1. Run the locked test and confirm it is RED with `NOT_IMPLEMENTED`.
  2. Implement in this order: `trim()` the input (JS `trim` strips exactly the `\s` set, including U+00A0 — AC-2, AC-7); `toLowerCase()` (never `toLocaleLowerCase` — AC-1, NFR-2); replace every run matched by one global regex over the single character class whitespace / `_` / `-` (`\s`, `_`, `-` inside one bracket, one `+`) with one `-` (AC-3, AC-7); then drop one leading and one trailing `-` with a regex of two anchored alternatives and no quantifier (AC-5; after step 3 a run is already a single `-`). Empty / whitespace-only / separator-only input falls out as `''` (AC-4, AC-5). No other character is touched (AC-6).
  3. Keep the file at 0 `import` lines and no module-level mutable state; regex literals may be module-level constants. Update the JSDoc to state the rules in one sentence each (lowercase, trim, collapse separators, strip edge `-`) and that the output is not HTML-escaped (spec §Untrusted inputs).
  4. Run the locked test until green, then the package typecheck. If a locked test looks wrong, stop with `NEEDS_CONTEXT`; never edit it.
- **Insights to read:** `reviewer-core/INSIGHTS.md` › "Adjacent unbounded regex runs made the skill scanner a ReDoS" — use exactly one quantified character class and no adjacent unbounded runs; the NFR-3 1,000,000-char budget test is the regression guard.
- **Skills:** —
- **Risk:** normal — new public API symbol that may later receive PR-derived (untrusted) text; ReDoS is the only realistic failure mode and is covered by NFR-3 plus the regex-shape rule.
- **Acceptance (typed, ids `T<n>.A<k>`, parsed by scripts/agent/acceptance.py):**
  - [T2.A1] test: `reviewer-core/test/slugify.test.ts` :: "AC-1"
  - [T2.A2] test: `reviewer-core/test/slugify.test.ts` :: "AC-2"
  - [T2.A3] test: `reviewer-core/test/slugify.test.ts` :: "AC-3"
  - [T2.A4] test: `reviewer-core/test/slugify.test.ts` :: "AC-4"
  - [T2.A5] test: `reviewer-core/test/slugify.test.ts` :: "AC-5"
  - [T2.A6] test: `reviewer-core/test/slugify.test.ts` :: "AC-6"
  - [T2.A7] test: `reviewer-core/test/slugify.test.ts` :: "AC-7"
  - [T2.A8] test: `reviewer-core/test/slugify.test.ts` :: "AC-8"
  - [T2.A9] test: `reviewer-core/test/slugify.test.ts` :: "NFR-3"
  - [T2.A10] grep: `^\s*import\b` in `reviewer-core/src/slugify.ts` expect 0
  - [T2.A11] grep: `toLocaleLowerCase` in `reviewer-core/src/slugify.ts` expect 0
  - [T2.A12] grep: `NOT_IMPLEMENTED` in `reviewer-core/src/slugify.ts` expect 0
  - [T2.A13] cmd: typecheck reviewer-core
  - [T2.A14] cmd: typecheck server
  - [T2.A15] cmd: unit reviewer-core
  - [T2.A16] cmd: locked
  - [T2.A17] semantic: `reviewer-core/package.json` and `reviewer-core/package-lock.json` are unchanged, and `reviewer-core/src/index.ts` differs from the base only by the T1 export block (NFR-1, NFR-4) (risk: normal)
  - [T2.A18] semantic: every regex in `reviewer-core/src/slugify.ts` has no nested quantifier and no two adjacent unbounded runs; the function never evaluates, logs or stores its input (NFR-2, NFR-3, spec §Untrusted inputs) (risk: normal)
- **Verify (local, targeted):** `cd reviewer-core && ../scripts/agent/with-env.sh npm run typecheck` and `cd reviewer-core && ../scripts/agent/with-env.sh npx vitest run test/slugify.test.ts`

## Risks
- NFR-3 wall-clock budget can flake on a slow or loaded runner (JIT warm-up, GC) — mitigation: one warm-up call before timing; the linear regex does ~1M chars in a few ms, far under 100 ms. If it flakes, the fix is a user decision on the locked test (`lock_tests.py --relock --by-user`), never an agent edit.
- NBSP silently normalised to a plain space in the test file — mitigation: `' '` escape mandated for the test-writer.
- `server-unit` CI breaks through the shared type-check — mitigation: T2.A14 `typecheck server`.

## Follow-ups
- `reviewer-core/README.md` §Public API: add `slugify` to the export list (via `doc-writer`, after the gate).
- No e2e flow (no UI, no route).

## Proposed extras (not planned)
- None.

## Open questions / assumptions
- NFR-3 is proven inside the locked unit file with a test named `NFR-3` — default assumed (see Requirements review).
- EC-1, EC-2, EC-7 examples asserted inside the AC-5, AC-3, AC-6 tests — default assumed.
