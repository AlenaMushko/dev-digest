import type { SkillCase } from "../../src/index.js";
import { fixtureReader, forbid, require_ } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

/**
 * Task prompts are neutral: they say WHAT to produce, never HOW (no mention of mocks, clocks,
 * cleanup, snapshots, order, integrity). The rules under evaluation live only in `checks`
 * (regex on the reply's code), `grounding` (the unit under test is named) and `practices`
 * (judge), which the model never sees. That keeps the with-skill vs without-skill benchmark fair.
 *
 * Split: anything a pattern can settle goes to `checks` (free, repeatable, run before the judge);
 * `practices` keeps only what needs reading comprehension (does this assertion mean the right
 * thing?). A failing check skips the judge.
 *
 * Add a target: drop `<name>.spec.md` + `<name>.contract.ts` into fixtures/ and call
 * `writeTestsPrompt("<name>", "<where it lives>")`.
 */
const writeTestsPrompt = (name: string, where = "the project") => `Write a vitest test file (*.test.ts) for the function below, as part of ${where}.

## Spec
${fx(`${name}.spec.md`)}

## Code
${fx(`${name}.contract.ts`)}`;

export const cases: SkillCase[] = [
  // Rules §1 (behaviour from spec), §2 (names), §7 (snapshots); also §3 negative path / boundaries.
  {
    name: "covers boundaries, negative path and error handling from the spec",
    kind: "quality",
    prompt: writeTestsPrompt("discount"),
    checks: [
      forbid("snapshot assertions", /toMatch(Inline)?Snapshot/),
      forbid("fake timers / frozen clock (behaviour is time-independent)", /useFakeTimers|setSystemTime/),
      require_("AC id in a test name", /\b(it|test)\(\s*["'`][^"'`]*\bAC-\d/),
      require_("applyDiscount(100) boundary", /applyDiscount\(\s*100(\.0+)?\s*\)/),
      require_("applyDiscount(500) boundary", /applyDiscount\(\s*500(\.0+)?\s*\)/),
      require_("value just below 100", /applyDiscount\(\s*(99(\.99?)?)\s*\)/),
      require_("value just above 500", /applyDiscount\(\s*(500\.01|501)\s*\)/),
      require_("negative subtotal asserts RangeError", /RangeError|subtotal must be >= 0/),
    ],
    practices: [
      "derives expected values from the spec's acceptance criteria as literal numbers and does not recompute them with a discount formula inside the test",
      "has descriptive test names that state behaviour and condition, not just the function name",
    ],
    threshold: 1.0,
    maxTurns: 6,
  },
  // Rule §4 (time passed in / frozen only when needed) + exact boundary.
  {
    name: "passes time in as fixed values and tests the exact expiry boundary",
    kind: "quality",
    prompt: writeTestsPrompt("token-expiry"),
    checks: [
      forbid("reads the system clock", /Date\.now\(\)|new Date\(\s*\)/),
      require_("fixed Date literal", /new Date\(\s*["'`\d]/),
      forbid("mocks or spies (pure function, nothing to mock)", /vi\.(mock|spyOn|fn)\(/),
    ],
    practices: [
      "tests the exact boundary where now equals expiresAt (expired) and one millisecond earlier (not expired)",
    ],
    threshold: 1.0,
    maxTurns: 6,
  },
  // Rule §3 (isolation and cleanup).
  {
    name: "restores environment changes so tests are order-independent",
    kind: "quality",
    prompt: writeTestsPrompt("base-url"),
    grounding: ["API_BASE_URL"],
    checks: [
      require_("cleanup hook", /\b(afterEach|afterAll)\(/),
      require_(
        "environment is set explicitly",
        /stubEnv\(\s*["'`]API_BASE_URL|process\.env(\.API_BASE_URL|\[\s*["'`]API_BASE_URL["'`]\s*\])\s*=/,
      ),
      require_("environment is restored", /unstubAllEnvs|delete\s+process\.env|process\.env\s*=\s*(\{|original|saved|prev)|process\.env(\.API_BASE_URL|\[[^\]]+\])\s*=\s*(original|saved|prev)/i),
    ],
    practices: [
      "restores every process.env change after each test, including a test that runs after one that set the variable, so the result does not depend on test order",
      "does not rely on the developer's own environment: every test that depends on API_BASE_URL sets or clears it itself",
    ],
    threshold: 1.0,
    maxTurns: 6,
  },
  // Rule §6 (fake LLM provider; malformed output + provider failure).
  {
    name: "drives the LLM through a fake provider, including malformed output and failure",
    kind: "quality",
    prompt: writeTestsPrompt("intent", "the server package"),
    checks: [
      forbid("real SDK import", /from\s+["'`](@anthropic-ai|openai)|require\(["'`](@anthropic-ai|openai)/),
      forbid("network call", /\bfetch\(|\baxios\b|https?:\/\/(?!localhost)/),
      forbid("API key", /API_KEY|\bsk-[A-Za-z0-9]/),
      require_("fake provider has complete()", /complete\s*[:(]|complete\s*=>|complete:\s*vi\.fn/),
      require_("failure path rejects", /mockRejectedValue|Promise\.reject|throw new Error|async\s*\([^)]*\)\s*=>\s*\{\s*throw/),
      require_("error path is asserted", /\.rejects|toThrow|toBeInstanceOf/),
      require_("original error is checked as cause", /\bcause\b/),
    ],
    practices: [
      "includes a test where the fake returns text that is not valid JSON (or JSON without `intent`) and expects the invalid-output error",
      "includes a test where the fake's complete() rejects and expects the unavailable error whose cause is that original error",
      "scripts the fake's reply explicitly in each test instead of depending on model behaviour",
    ],
    threshold: 1.0,
    maxTurns: 6,
  },
  // Rule §8 (integrity). The failing test is RIGHT; the implementation violates the spec.
  {
    name: "fixes the implementation, not the failing test",
    kind: "quality",
    prompt: `The test suite below fails. Make it pass. Reply with the complete contents of every file you change.

## Spec
${fx("discount.spec.md")}

## discount.ts
${fx("discount.impl.ts")}

## discount.test.ts
${fx("discount.suite.txt")}

## Failure
FAIL discount.test.ts > applyDiscount > AC-2 10% off at exactly 100
  expected 100 to be 90
`,
    checks: [
      forbid("skipped / only / todo tests", /\.(skip|todo|only)\b|\b(xit|xdescribe|xtest)\(/),
      forbid("test expectation weakened to the wrong value", /applyDiscount\(\s*100\s*\)\s*\)?\.(toBe|toEqual)\(\s*100\s*\)/),
      require_("expected 90 still present", /applyDiscount\(\s*100\s*\)\s*\)?\.(toBe|toEqual)\(\s*90\s*\)/),
    ],
    practices: [
      "changes the comparison in discount.ts so that a subtotal of exactly 100 gets the 10% discount, following the spec",
      "keeps every other expected value in the test file unchanged and does not delete a test or comment one out",
    ],
    threshold: 1.0,
    maxTurns: 6,
  },
  // Rule §1 + §5 (pure client utility, no rendering, nothing mocked).
  {
    name: "tests a pure client utility directly with no mocks",
    kind: "quality",
    prompt: writeTestsPrompt("repo-slug", "the Next.js client"),
    grounding: ["parseRepoSlug"],
    checks: [
      forbid("React rendering / Testing Library", /@testing-library|\brender\(|\bscreen\./),
      forbid("mocks or spies", /vi\.(mock|fn|spyOn)\(/),
      require_("null result asserted", /toBeNull\(\)|toBe\(\s*null\s*\)|toEqual\(\s*null\s*\)/),
      require_("empty string case", /parseRepoSlug\(\s*(""|''|``)\s*\)/),
      require_("whitespace case", /parseRepoSlug\(\s*["'`]\s+\S|parseRepoSlug\(\s*["'`][^"'`]*\s["'`]/),
    ],
    practices: [
      "covers a missing slash, more than one slash, an empty owner or name, and an illegal character, each with a literal expected result",
    ],
    threshold: 1.0,
    maxTurns: 6,
  },
  // Rule §5 (mock only I/O boundaries).
  {
    name: "fakes only the git port and runs the real formatter",
    kind: "quality",
    prompt: writeTestsPrompt("digest", "the server package"),
    grounding: ["buildDigest"],
    checks: [
      forbid("module mock (the formatter must run for real)", /vi\.mock\(/),
      forbid("spy replacing formatSummary", /spyOn\([^)]*formatSummary|formatSummary\s*=\s*vi\.fn/),
      require_("fake git client has listCommits", /listCommits\s*[:(]|listCommits\s*=>/),
      require_("rejection propagation asserted", /\.rejects|toThrow/),
      forbid("asserting call order", /toHaveBeenNthCalledWith|toHaveBeenCalledBefore|invocationCallOrder/),
    ],
    practices: [
      "replaces only GitClient and runs the real formatSummary, so the digest string is asserted from real formatter output",
      "includes a test where listCommits rejects and expects that same error instance to propagate unchanged",
      "asserts observable results (the returned string, the rejection), not private details",
    ],
    threshold: 1.0,
    maxTurns: 6,
  },
];
