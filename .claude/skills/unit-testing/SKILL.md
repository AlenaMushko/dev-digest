---
name: unit-testing
description: "Rules for writing plain unit tests (*.test.ts, not *.it.test.ts or React component/hook tests): behaviour from specs and contracts, descriptive names, isolation and cleanup, time frozen only when behaviour depends on it, mock only I/O boundaries, LLM through a fake provider, no snapshots of dynamic output. Use when writing or reviewing a *.test.ts in server/, reviewer-core/ or client/ (pure functions only)."
---

# Unit testing rules (`*.test.ts`)

Scope: plain unit tests. Not for `*.it.test.ts` (real Postgres). Not for React component / hook rendering: use `react-testing-library`. Client pure code (utils, validators, formatters, domain logic) is in scope.

## 1. What to assert

- Test observable behaviour (return value, thrown error, emitted output, call at an I/O boundary), never internals: private functions, intermediate state. Assert call order only when ordering is an explicit behavioural, security or transactional requirement.
- Derive expected values from the SPEC and acceptance criteria first for business behaviour; types, schemas and public contracts define structure but may not define business rules. Never derive them from reading the current implementation.
- Never reproduce implementation logic to compute an expected value. Use literal, hand-checkable values.
- Cover what the behaviour needs: happy path, negative path, edge cases, boundary values (0, 1, max, max+1, empty, null), and error handling. Typological, not exhaustive.

## 2. Names and comments

- Name states behaviour and condition: `rejects a token that expired 1s ago`, not `test 3` or `works`. Include the AC id when the spec has one (`AC-3 ...`, no brackets).
- Add a one-line comment above an assertion only when the business reason is not obvious from the name and values. No comment for self-evident checks.

## 3. Independence

Each test passes alone, in any order, in any time zone, with any locale and any `process.env`.

- Build fixtures inside the test or `beforeEach`; share no mutable state.
- Seed or inject randomness and ids; do not assert on unseeded random values.
- Restore what you changed in `afterEach`: `vi.restoreAllMocks()`, `vi.unstubAllEnvs()`, `vi.unstubAllGlobals()`, `vi.useRealTimers()`, temp files.
- Set every env var the code reads; do not rely on the developer's environment.
- No real network, filesystem outside a temp dir, or external service.

## 4. Time

Freeze the clock only when the behaviour depends on time (expiry, durations, "today", ordering by date):

```ts
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2025-01-15T10:00:00Z")); });
afterEach(() => { vi.useRealTimers(); });
```

Use literal UTC instants in expectations; never `Date.now()` / `new Date()` computed in the test. Otherwise leave time alone.

## 5. Mocks

- Mock only I/O boundaries: network, filesystem, git, database, LLM, clock (when §4 applies).
- Never mock the unit under test or pure collaborators (domain functions, mappers, formatters, client utils): run them for real.
- Prefer port fakes (`server/src/adapters/mocks.ts`: `MockGitClient`, ...) over `vi.mock` of internal modules.
- Assert a boundary call only when that call is the behaviour ("posts exactly one comment").

## 6. LLM

Only through a fake provider: `MockLLMProvider` (server) or a stub of the `LLMProvider` port (reviewer-core). No keys, no SDK, no network. Script each response explicitly, including the malformed / failing one that matters.

## 7. Snapshots

No `toMatchSnapshot()` / `toMatchInlineSnapshot()` on dynamic output (timestamps, ids, random values, LLM text, unordered collections). Assert concrete fields (`toEqual`, `toMatchObject`, `expect.any(String)` for shape). Never run `-u` to get green.

## 8. Integrity and test-first

- Never weaken an assertion, `.skip` / `.only`, delete a test, or change an expected value to get green. A failing test means a bug in the code, or a wrong expectation to fix against the spec, not to bend towards the output.
- Test-first (RED): run the new tests before implementing and confirm each fails for the expected reason (assertion mismatch or not-implemented stub), not an import, syntax or setup error. If a new test passes before implementation, investigate whether the behaviour already exists or the test fails to detect the missing behaviour.
