# Cross-module specifications

This directory holds a spec **only if it affects two or more modules**
(`server`, `client`, `reviewer-core`, `mcp`, `e2e`). Layout: `specs/<feature>/SPEC.md`
(+ `PLAN.md` from the implementation-planner).

## Where does a spec go?

| The feature changes… | Location |
|---|---|
| two or more modules (e.g. a shared contract + API + UI) | `specs/<feature>/` |
| one module only | `<module>/specs/<feature>/` |

## Rules

1. **Cross-module only.** One-module specs stay in their module; never put them here.
2. **No duplicates.** A spec lives in exactly one place. Other modules link to it; they do not copy it.
3. **Promote, don't copy.** If a module spec grows to touch another module, move it here and leave no copy behind.
4. **Legacy.** Existing specs in `docs/specs/` stay where they are; new cross-module specs go here.
5. Format and EARS rules: `.claude/agents/spec-creator.md`.
