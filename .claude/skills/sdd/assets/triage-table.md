## Findings triage — run <run-id>, state <state-id>, round <n>/2

Sources: architecture-reviewer (<artifact path>), plan-verifier (<artifact path>). Same finding from both → one row.

| # | Sev | Origin | file:line | Rule / AC | Claim | Proposed fix | Track | Files owned | Default |
|---|---|---|---|---|---|---|---|---|---|
| 1 | CRITICAL | new | server/src/…:42 | onion: route imports drizzle | … | move query into repository | backend | server/src/… | FIX |
| 2 | WARNING | new | client/…:10 | AC-4 weakly asserted | … | … | ui | … | ASK |
| 3 | SUGGESTION | new | … | … | … | … | … | … | BACKLOG |
| 4 | WARNING | legacy | … | … | … | — | — | — | SKIP |
| 5 | CRITICAL | new | — | needs spec/locked-test change | … | — | — | — | ESCALATE |

Defaults: CRITICAL=FIX, WARNING=ASK, SUGGESTION=BACKLOG, legacy=SKIP, anything touching SPEC/PLAN/locked tests=ESCALATE.
Reply with numbers: `fix 1,2 · backlog 3 · skip 4 · escalate 5` (or "ok defaults").
