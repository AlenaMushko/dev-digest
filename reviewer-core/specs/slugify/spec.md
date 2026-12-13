# Spec: slugify helper in reviewer-core
Spec ID: F001
Parent: none
Created: 2026-12-07
Status: approved
Supersedes: none

## Problem and user
Engine and server developers have no shared helper that turns free text (titles, names) into a
normalised slug. `reviewer-core/src/index.ts:1-107` exports prompt, intent, smart-diff, grounding,
structured-output, review and output helpers, but no slug helper; the closest is
`normalizePath` (`reviewer-core/src/smart-diff/classify.ts:35`), which normalises paths only.
This is also a deliberately small probe feature for the SDD pipeline.

Package affected: `reviewer-core` only. Designs: none.

## Goals / Non-goals
Goals
- G1. A pure, dependency-free function `slugify(s: string): string` in one flat file
  `reviewer-core/src/slugify.ts` (extra requirement, verbatim in the brief).
- G2. It lowercases, trims, and collapses each run of whitespace, `-` or `_` into one `-`, and
  drops a leading or trailing `-` from the result.
- G3. Input that is empty after trimming, or made only of separators, returns `''`.
- G4. Exported through `reviewer-core/src/index.ts`, the package's only public API
  (`reviewer-core/AGENTS.md:13`, `:19`).
- G5. Unit tests in `reviewer-core/test/` (extra requirement).

Non-goals
- No new dependency, no subfolder, no change to existing exports.
- No transliteration (e.g. `é` → `e`) and no maximum output length.
- No removal of characters other than whitespace, `-` and `_` (user decision: keep them, only lowercase).
- No runtime guard for non-string input: the TypeScript `string` signature is the contract (user decision).
- No callers in `server/`, `client/` or `mcp/` in this feature.

## User stories
- US-1. As a reviewer-core consumer, I want `slugify` to turn free text into a lowercase,
  dash-separated slug, so that I get stable identifiers without writing my own normalisation.
- US-2. As a server developer, I want `slugify` exported from `@devdigest/reviewer-core`'s
  `src/index.ts`, so that I import it the same way as every other engine helper.

## Acceptance criteria (EARS)
- AC-1 (US-1). WHEN `slugify` receives a string containing uppercase letters, `slugify` shall
  return those letters lowercased (`"Hello World"` → `"hello-world"`, `"ÉCOLE"` → `"école"`).
- AC-2 (US-1). WHEN `slugify` receives a string with leading or trailing whitespace, `slugify`
  shall return the result without that whitespace (`"  hello  "` → `"hello"`).
- AC-3 (US-1). WHEN `slugify` receives a string containing a run of one or more whitespace,
  `-` or `_` characters between two other characters, `slugify` shall replace the whole run with
  exactly one `-` (`"a  b"` → `"a-b"`, `"a__b"` → `"a-b"`, `"a - _b"` → `"a-b"`,
  `"a\tb\nc"` → `"a-b-c"`, `"foo-bar"` → `"foo-bar"`).
- AC-4 (US-1). IF the input is empty or contains only whitespace, THEN `slugify` shall return
  `''` (`""` → `""`, `"   \t\n"` → `""`).
- AC-5 (US-1). IF the result would start or end with `-` (input edges made of `-` or `_` after
  trimming), THEN `slugify` shall drop that leading/trailing `-` (`"-foo_"` → `"foo"`,
  `" _foo- "` → `"foo"`, `"-_-"` → `""`).
- AC-6 (US-1). `slugify` shall keep every character other than whitespace, `-` and `_`
  unchanged apart from lowercasing (`"Fix: Bug!"` → `"fix:-bug!"`, `"Café"` → `"café"`).
- AC-7 (US-1). `slugify` shall treat as whitespace every character matched by the JavaScript
  `\s` class, including U+00A0 (`"a b"` → `"a-b"`).
- AC-8 (US-2). The reviewer-core public entry `src/index.ts` shall export `slugify`, and the
  exported function shall return `"hello-world"` for `" Hello  World "`.

## Edge cases
| ID | Situation | Expected behaviour | Covering AC |
|---|---|---|---|
| EC-1 | Input is only separators (`"-_-"`, `" - "`) | `''` | AC-5 |
| EC-2 | Mixed separator run (`"a -_ b"`) | one `-` | AC-3 |
| EC-3 | Tabs, newlines, NBSP inside text | treated as whitespace → `-` | AC-3, AC-7 |
| EC-4 | Input already a slug (`"foo-bar"`) | returned unchanged | AC-3 |
| EC-5 | Whitespace-only input | `''` | AC-4 |
| EC-6 | Non-ASCII uppercase (`"ÉCOLE"`) | lowercased, letters kept | AC-1, AC-6 |
| EC-7 | Punctuation / emoji / `/` / `.` | kept as-is | AC-6 |

## Non-functional requirements
- NFR-1 Dependency-free: `reviewer-core/src/slugify.ts` has 0 `import` statements and adds 0
  entries to `reviewer-core/package.json`.
- NFR-2 Pure and deterministic: no I/O, no global state, locale-independent lowercasing
  (`toLowerCase`, not `toLocaleLowerCase`), so the same input gives the same output on every host.
- NFR-3 Linear time: every regex used has no nested quantifiers (no catastrophic backtracking);
  a 1,000,000-character input completes in under 500 ms on the CI runner (budget raised from 100 ms after a flaky CI run at 128 ms).
- NFR-4 Compatibility: existing exports of `src/index.ts` stay unchanged; `npm run typecheck`
  in `reviewer-core` and `server-unit` CI stay green (server type-checks against
  `../reviewer-core/src`, `TESTING.md:98-99`).

## Dependencies and rollout
n/a — single-module, additive export; no contract, DB, flag or migration. Rollback = revert the commit.

## Verification
| AC | Level | Where | Fixture / precondition |
|---|---|---|---|
| AC-1 | unit | reviewer-core `npm test` (`reviewer-core/test/slugify.test.ts`, CI `reviewer-core.yml`) | literal strings |
| AC-2 | unit | same | literal strings |
| AC-3 | unit | same | literal strings |
| AC-4 | unit | same | literal strings |
| AC-5 | unit | same | literal strings |
| AC-6 | unit | same | literal strings |
| AC-7 | unit | same | literal strings |
| AC-8 | unit | same, importing from `../src/index.js` | none |

## Inputs and provenance
| Input | Source | Owner module | Format / contract | Trust |
|---|---|---|---|---|
| `s` | caller of `slugify` (future: server code) | reviewer-core | TypeScript `string` parameter; no Zod contract | untrusted content possible (see below) |

No cross-module call: the function is called in-process; no HTTP route, MCP tool, DB table or Zod contract.

## Untrusted inputs
`s` may later carry PR- or repo-derived text. Handling: the function never evaluates or
interprets its input, only maps characters (NFR-2); runtime is linear in input length (NFR-3),
so there is no ReDoS; nothing is logged. Output is not HTML-escaped and keeps characters such as
`<` (AC-6): callers that render it must escape it themselves. No size limit inside the helper
(callers own limits). Non-string input is out of scope (Non-goals).

## Open questions
None — all four questions answered by the user on 2026-12-07 (Q1=A strip edge separators,
Q2=A keep other characters, Q3=A JS `\s` + locale-independent lowercase, Q4=A no runtime guard).
