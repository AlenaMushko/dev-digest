# Feature specifications

One feature = one directory with its specification and implementation plan side by side.
Written by `spec-creator` (`spec.md`) and `implementation-planner` (`plan.md`); format and EARS rules:
`.claude/agents/spec-creator.md`. A write guard (`scripts/agent/guard_agent_writes.py`) lets each agent write only its own file
inside the feature directory bound to the run.

```
specs/<slug>/{spec.md, plan.md}                cross-module feature (2+ modules)
specs/<parent-slug>/<sub-slug>/{spec.md, plan.md}   sub-feature (one level only)
<package>/specs/<slug>/{spec.md, plan.md}      one-module feature (server|client|reviewer-core|mcp|e2e)
```

## Rules

1. **ID = slug.** The directory name is a lowercase kebab-case slug (no `F###` prefix, no dates; `spec` and `plan` are reserved).
   Allocate with `python3 scripts/agent/specs.py next --slug <name> [--scope <package>] [--parent <dir>]`; it prints the dir
   (does not create it) and fails if it already exists.
2. **Where.** Two or more modules → `specs/`; one module → `<package>/specs/`. Sub-features always live under their parent, wherever
   the parent is. A parent without sub-features needs `spec.md`; with them it may keep an umbrella spec or none.
3. **Metadata, not file names.** Header lines `Spec ID` (= slug), `Parent`, `Created: YYYY-MM-DD`, `Status`, `Supersedes`.
4. **Requirement ids** `AC-n`, `US-n`, `EC-n` are unique inside one spec; elsewhere cite `<slug>/AC-3`
   Tests carry `AC-n` in their name.
5. **Status.** Agents write `draft` only. The user approves through the main session: `python3 scripts/agent/specs.py approve <dir>/spec.md --by-user`
   sets `approved` and records a sha256 outside the repo; `specs.py verify <dir>/spec.md` fails closed on any later change, deletion or
   missing record. A plan can be approved (and written) only while its spec is approved and intact. An approved spec is changed only by a
   new spec with `Supersedes:`.
6. **No duplicates.** A spec lives in exactly one place; other modules link to it. Promote by moving, never by copying.
7. **Legacy.** `docs/specs/**` and the flat `<package>/specs/**` specs (for example `client/specs/m1-severity-filter`,
   `mcp/specs/SPEC.md`) stay as they are; `python3 scripts/agent/specs.py lint` skips dirs without `spec.md`.

## Migrated F### specs

The first specs used `F###-slug` dirs with `spec/SPEC.md` + `plan/PLAN.md`. They were moved (bytes unchanged, sha256 approval records
re-keyed with `specs.py migrate-records`) and keep their sealed header ids:

| Old | New | Old citation |
|---|---|---|
| `reviewer-core/specs/F001-slugify` | `reviewer-core/specs/slugify` | `F001/AC-n` |
| `specs/F002-project-context` | `specs/project-context` | `F002/AC-n` |
| `specs/F002-project-context/F002-01-project-context-edit` | `specs/project-context/project-context-edit` | `F002-01/AC-n` |

A citation `F002/AC-n` in code, tests or docs means `project-context/AC-n` of the migrated spec. `plan_lint.py` and `specs.py lint`
accept these legacy ids (`LEGACY_IDS` in `scripts/agent/specs.py`) so sealed files need no edit.
