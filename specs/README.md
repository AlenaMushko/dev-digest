# Feature specifications

One feature = one directory with its specification and implementation plan side by side.
Written by `spec-creator` (`spec/SPEC.md`) and `implementation-planner` (`plan/PLAN.md`); format and EARS rules:
`.claude/agents/spec-creator.md`. A write guard (`scripts/agent/guard_agent_writes.py`) lets each agent write only its own file
inside the feature directory bound to the run.

```
specs/F001-blast-radius/                       cross-module feature (2+ modules)
  spec/SPEC.md   plan/PLAN.md
  F001-01-backend/{spec/SPEC.md, plan/PLAN.md}   sub-feature (one level only)
  F001-02-ui/{spec/SPEC.md, plan/PLAN.md}
<package>/specs/F002-slug/{spec,plan}/...      one-module feature (server|client|reviewer-core|mcp|e2e)
```

## Rules

1. **ID = directory prefix.** `F###` (global counter over `specs/` and every `<package>/specs/`) and `F###-NN` for sub-features,
   followed by a kebab-case name. Allocate with `python3 scripts/agent/specs.py next --slug <name> [--scope <package>] [--parent <dir>]`.
2. **Where.** Two or more modules → `specs/`; one module → `<package>/specs/`. Sub-features always live under their parent, wherever
   the parent is. A parent without sub-features needs `spec/SPEC.md`; with them it may keep an umbrella spec or none.
3. **Metadata, not file names.** Header lines `Spec ID`, `Parent`, `Created: YYYY-MM-DD`, `Status`, `Supersedes`. No dates in names.
4. **Requirement ids** `AC-n`, `US-n`, `EC-n` are unique inside one spec; elsewhere cite `F001-01/AC-3`. Tests carry `AC-n` in their name.
5. **Status.** Agents write `draft` only. The user approves through the main session: `python3 scripts/agent/specs.py approve <SPEC.md> --by-user`
   sets `approved` and records a sha256 outside the repo; `specs.py verify <SPEC.md>` fails closed on any later change, deletion or
   missing record. An approved spec is changed only by a new spec with `Supersedes:`.
6. **No duplicates.** A spec lives in exactly one place; other modules link to it. Promote by moving, never by copying.
7. **Legacy.** `docs/specs/**` and the flat `<package>/specs/**` specs (for example `client/specs/m1-severity-filter`,
   `mcp/specs/SPEC.md`) stay as they are; no migration. `python3 scripts/agent/specs.py lint` checks only `F###` features.
