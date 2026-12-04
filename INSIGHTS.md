# Insights

Cross-package and process lessons (planning, research, AI agents and tools, token/context cost, review habits). Package-specific lessons live in `<package>/INSIGHTS.md`. Traps, non-obvious behaviour, approaches that
failed and why. Read the relevant section on demand, never whole. Maintained by the
`engineering-insights` skill (`.claude/skills/engineering-insights/SKILL.md`).
Append-only: newest at the bottom of each section. Corrections go in as
`> **Superseded YYYY-MM-DD:** …`, never as deletions.

Entry format (Session Notes and Open Questions are `- YYYY-MM-DD — …` one-liners):

```
### YYYY-MM-DD — short imperative title
**Insight:** symptom + root cause — what is non-obvious
**Rule:** ALWAYS/NEVER <action> — because <reason>
**Evidence:** path/to/file.ts → symbolName() | test name | command
```

Only add an entry if it is non-obvious from reading the code, specific, and
actionable cold.

---

## What Works

### 2026-12-04 — Reuse existing findings for small corrections
**Insight:** Context: updating existing research or code. Mistake to avoid: repeating full research, reviews or tests for a small correction, which wastes tokens.
**Rule:** ALWAYS reuse existing findings and validate only the affected areas unless a broader check is justified — because re-running everything costs tokens and time without new information.
**Evidence:** user correction during MCP work (2026-12-04)

## What Doesn't Work

### 2026-12-04 — Verify research claims against primary sources
**Insight:** Context: technical research and best practices. Mistake: relying on secondary summaries without reading the official documentation.
**Rule:** ALWAYS verify key claims against primary sources (official docs, changelogs, source) and explicitly mark anything unverified — because secondary summaries are often stale or wrong.
**Evidence:** user correction during MCP research (2026-12-04); `researcher` agent report "not found" list

### 2026-12-04 — Qualify token and performance estimates
**Insight:** Context: token usage and performance analysis. Mistake: presenting approximate token costs as universal measurements.
**Rule:** ALWAYS measure actual usage, or state the estimate's assumptions and limits — because token cost varies by tokenizer, model and content.
**Evidence:** user correction during MCP token-cost discussion (2026-12-04)

### 2026-12-04 — Get approval on research before planning implementation
**Insight:** Context: architecture and technology evaluation. Mistake: moving to implementation planning before the recommendations were approved.
**Rule:** ALWAYS present recommendations, trade-offs and sources first and wait for approval before planning — because the plan builds on a decision the user has not yet made.
**Evidence:** user correction during MCP evaluation (2026-12-04); see also memory `staged-work-approval`

## Codebase Patterns

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions
