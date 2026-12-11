# Plan: Onboarding Architecture card — system diagram
Plan for: system-diagram
Spec: specs/onboarding-generator/system-diagram/spec.md
Created: 2026-12-09
Status: approved
Mode: standard
Execution: single-agent — (a) two tracks with disjoint files (backend, ui): held; (b) more than 6 tasks: NOT held (6 tasks, and the server chain T2 → T3 → T5 is sequential); (c) wall-clock matters more than tokens: NOT held (the user asked for a bounded plan; only T6 can run in parallel with the server work). One `implementer-backend` runs T1-T5 in order; T6 is run by a separate `implementer-ui` in Wave 1, in parallel with T2 and T4, because its file set (`client/`) is disjoint from theirs (`server/`), so there is no file conflict and no shared hot spot; T1 (Wave 0) has already changed the client contract copy.
Arch plan review: required — the plan changes a contract (both `knowledge.ts` copies) and spans 2 packages (server, client). No new module or layer: everything stays inside `server/src/modules/onboarding/` and the existing client Architecture card.

## Goal
Replace the directory-based Architecture diagram with a deterministic system diagram (technologies, grounded major versions, connections) built from manifests by a pure detector, whenever at least 2 components and 1 edge are detected; otherwise keep today's directory diagram. Colour boxes by kind on the client with CSS variables, with an accessible name and no interactivity.

## Non-goals
- Hover, click, tooltip, side panel, file list, legend (the user's explicit decision), any change to repo-intel, `extract.ts`, the LLM schema (`llm-schema.ts`), the system prompt, `buildDiagram`, `collectManifests` limits or the Mermaid theme.
- No migration, no backfill, no new log fields, no new LLM request, no README work in this plan (Follow-ups).
- `reviewer-core/` and the `server/src/platform/{grounding,prompt,structured}.ts` shims are not changed.
- Anything in the spec's Non-goals (schema.prisma, Dockerfile, lockfiles, README detection, API versions).

## Requirements review
- AC-3 says "leading numeric major (optionally `.minor`)" but its examples give major only (`~18.2` → `18`) — spec AC-3 — assumption: output the major only; the `^\d{1,4}(\.\d{1,4})?$` check still guards the result.
- AC-9.4 (`depends_on` edge "where both map to different components") does not define how a compose service maps to a component — spec AC-9, AC-6 — assumption: a service maps (i) to the component of its image repo if that is in the rule table, else (ii) to the single client or server component of `<build context>/package.json` when that manifest yields exactly one of them, else to nothing. Easy to drop if the user prefers image-only mapping (CookBook edges also come from rules 1-2).
- AC-13 says `./x` is "normalised to `x`" but `isSafeDir` (`server/src/modules/onboarding/manifests.ts:10-13`) rejects a `.` segment — assumption: the normalisation (strip `./`, trailing `/`, skip `.`) happens in the new `extraManifestDirs`, before `isSafeDir`; `collectManifests` stays unchanged.
- AC-12/AC-13 "at most 8 extra attempts" has no counter in `collectManifests`; the cap is enforced by `extraManifestDirs` (≤ 4 + ≤ 4) — consistent with the spec.
- AC-22 allows an integer component count in the generation log line — assumption: not added (the log field set stays as in `onboarding-generator/AC-53`; fewer chances to break `onboarding-security.it.test.ts`).
- AC-20 / AC-19 contract tests pass right after Wave 0 because the contract is a Wave 0 deliverable (same pattern as the parent's T1) — the RED check will see them green; they are regression locks, not RED proofs. Flag to the main session (`red_check.py` exemption).
- Verification row "AC-17: request has no node block" needs the test to capture the LLM request; `MockLLMProvider` (`server/src/adapters/mocks.ts:61`) must be wrapped by a recording fake in the test.

## Decisions (standard)
| # | Topic | Options | Recommended | Trade-offs & risks | Source |
|---|---|---|---|---|---|
| D1 | Where `extraManifestDirs` lives | (a) `manifests.ts` next to `isSafeDir`; (b) `domain/` | (a) | Pure function; `manifests.ts` may import the domain compose parser (outer → inner is allowed); avoids domain → `manifests.ts` import | spec AC-12, `manifests.ts:10-13` |
| D2 | Compose parser file | (a) NEW `domain/compose.ts` (parser) + NEW `domain/component-rules.ts` (closed tables); (b) all in `components.ts` | (a) | 3 small pure domain files instead of one large; each unit-testable; domain layer already has ≥2 files so the folder is legitimate | onion-architecture §3 |
| D3 | System-vs-fallback decision | (a) pure `pickSystemDiagram` in `diagram.ts`; (b) inline in `generate.ts` | (a) | AC-16 and AC-21 become unit-testable without the runner | spec AC-16, AC-21 |
| D4 | Node colouring | (a) optional `nodeStroke` prop on `MermaidDiagram` + effect that sets inline `stroke` on the rendered SVG node; (b) Mermaid `classDef` | (a) | `classDef` is rejected by the spec (locked regexes); inline style needs `!important` because Mermaid injects its own `<style>`; real-SVG node ids are only verifiable manually (spec "quality" row) | spec AC-24, Q1 |
| D5 | Accessible name | (a) `ariaLabel` prop on `MermaidDiagram` container (`role="img"`); (b) wrapper in `ArchitectureSection` | (a) | The role exists only when the diagram actually rendered (an invalid diagram renders `null`) | spec AC-26 |
| D6 | System-mode shape of `TourInput.diagram` | (a) keep `{ source, nodes }` with `nodes: []`; (b) change the type | (a) | No type change for locked tests; `nodes: []` also makes `groundOutput` (`nodeCount` 0) ignore every model label as a second guard | `types.ts:135`, `grounding.ts:164-167` |

## Global constraints
- Contracts: two byte-identical copies (`server/src/vendor/shared`, `client/src/vendor/shared`), `scripts/check-contracts.sh`; changed only in Wave 0 (T1). One OPTIONAL field, no `.default`, no other field touched.
- Commands run from inside the package dir (pnpm: `server`, `client`; npm: `mcp`).
- Domain code (`server/src/modules/onboarding/domain/*`, `manifests.ts` additions): no `fs`, no `drizzle-orm`, no `fastify`, no runtime `zod`, and no runtime (value) import from `@devdigest/shared` — only `import type`; no I/O, no LLM; deterministic (sorted, no clocks, no randomness).
- `reviewer-core/` and the `server/src/platform/{grounding,prompt,structured}.ts` shims are not changed (so server CI is not triggered through `reviewer-core`).
- No repo-derived string in any label except a version matching `^\d{1,4}(\.\d{1,4})?$` (spec AC-15); no component text in logs.
- Locked parent tests stay green and unchanged: `server/test/onboarding-diagram.test.ts`, `onboarding-security.it.test.ts`, `onboarding-generate.it.test.ts`, `onboarding-contract.test.ts`, `onboarding-tour.test.ts`, `onboarding-facts.test.ts`, `onboarding-prompt-nodes.test.ts`; client `OnboardingView.test.tsx`, `OnboardingView.actions.test.tsx`, `ArchitectureSection.test.tsx`.
- Reuse, do not duplicate: `sanitizeLabel` (`domain/diagram.ts:10`), `redactText` (`domain/redact.ts`), `SERVICE_NAME_RE` / `MAX_DIAGRAM_NODES` / `MAX_EVIDENCE` / `MAX_FILES_READ` (`constants.ts`), `isSafeDir` (`manifests.ts`), `parseEnvNames`/`Facts.envNames`/`Facts.index` (`domain/facts.ts`).
- Tests use deterministic mocks only: `MockLLMProvider` with a schema-valid fixture, plus a small local failing `LLMProvider` fake for the error path (mocks cannot throw); no real keys.

## Interfaces (standard)
- `OnboardingComponentKind` (zod enum of the nine kinds), `OnboardingComponent = { index: int 0..11, kind, name: string ≤ 60, version: string ≤ 20 | null (explicit null), evidence: string[1..5] }` — NEW in `knowledge.ts` (both copies); produced by T1, consumed by T3, T4, T5, T6.
- `OnboardingArchitectureSection.components?: OnboardingComponent[]` (`.max(12).optional()`) — NEW field of `knowledge.ts:108`; T1.
- `ComponentEdge = { from: number; to: number; label: string }` and `DetectedComponents = { components: OnboardingComponent[]; edges: ComponentEdge[] }` — NEW in `server/src/modules/onboarding/types.ts`; T1.
- `TourInput.components?: OnboardingComponent[]` — NEW optional field in `types.ts:130`; type in T1, passthrough in T5.
- `detectComponents(input: { manifests: ManifestFile[]; facts: Facts; ranked: ScoredFile[] }): DetectedComponents` — NEW `domain/components.ts`; stub T1, real T3, consumed by T5.
- `extraManifestDirs(root: ManifestFile[], topDirs: string[], chosen: string[]): string[]` — NEW export of `manifests.ts` (≤ 4 normalised, safe compose build contexts, path ascending, then ≤ 4 `topDirs` not in `chosen` or the contexts); stub T1, real T2, consumed by T5.
- `parseComposeServices(text: string): ComposeService[]` with `ComposeService = { name: string; image: string | null; build: string | null; dependsOn: string[] }` — NEW `domain/compose.ts`; T2, consumed by T2 (`extraManifestDirs`) and T3.
- `buildSystemDiagram(components: OnboardingComponent[], edges: ComponentEdge[]): string` — NEW in `domain/diagram.ts`; stub T1, real T4.
- `pickSystemDiagram(detected: DetectedComponents): { source: string; components: OnboardingComponent[] } | null` — NEW in `domain/diagram.ts` (null unless ≥ 2 components and ≥ 1 edge); stub T1, real T4, consumed by T5.
- `MermaidDiagram({ chart, nodeStroke?, ariaLabel? }: { chart: string; nodeStroke?: Record<string, string>; ariaLabel?: string })` — existing `client/src/components/mermaid-diagram/MermaidDiagram.tsx`, two optional props added in T6 (`nodeStroke`: node id `n<int>` → CSS variable name such as `--accent`).
- `applyNodeStroke(container: HTMLElement, nodeStroke: Record<string, string>): void` — NEW `client/src/components/mermaid-diagram/helpers.ts`; T6.
- `componentStrokes(components: OnboardingComponent[]): Record<string, string>` and `componentsLabelText(components: OnboardingComponent[]): string` — NEW `ArchitectureSection/helpers.ts`; T6.
- i18n key `onboarding.architecture.diagramLabel` — NEW in `client/messages/en/onboarding.json` (the only locale present); T6.

## Locked acceptance tests (standard)
Written by `test-writer` after Wave 0 and before T2-T6, then locked; none is in any task's Files owned. Test names carry the ids (`it("AC-3 ...")`).
| Test file (NEW) | Covers (AC ids) | Lane | Needs stubs from |
|---|---|---|---|
| `server/test/onboarding-components.test.ts` | AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, EC-1, EC-2, EC-3, EC-4, EC-5, EC-6, EC-7, EC-8, EC-10, EC-11, EC-13, EC-15, EC-24 | unit | T1 (`detectComponents`) |
| `server/test/onboarding-components-latency.test.ts` | NFR-2 | unit (benchmark) | T1 (`detectComponents`, `buildSystemDiagram`) |
| `server/test/onboarding-manifest-dirs.test.ts` | AC-12, AC-13, EC-12, EC-25 | unit (spy `ManifestReader` through `collectManifests`) | T1 (`extraManifestDirs`) |
| `server/test/onboarding-system-diagram.test.ts` | AC-14, AC-15, AC-16, AC-21, EC-9, EC-16 | unit | T1 (`buildSystemDiagram`, `pickSystemDiagram`) |
| `server/test/onboarding-system-diagram.it.test.ts` | AC-13, AC-17, AC-18, AC-21, AC-22, EC-14, EC-16, EC-17, EC-18, EC-19 | it (Docker, temp clone, mock LLM) | T1 (all server stubs) |
| `server/test/onboarding-components-contract.test.ts` | AC-19, AC-20, EC-21 | unit | T1 (contract) |
| `client/src/test/onboarding-components-contract.test.ts` | AC-19, AC-20 | client | T1 (contract) |
| `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.components.test.tsx` | AC-23, AC-24, AC-25, AC-26, EC-20, EC-23 | client (Mermaid mocked: `parse` true, `render` returns an SVG string with `flowchart-n<i>-<k>` groups) | T1 (contract types only) |

`scripts/check-contracts.sh` (runner id `contracts`) is the AC-19 identical-copies gate. e2e smoke and the manual real-Mermaid check on CookBook_fool are Follow-ups, not locked.

## Waves (single-agent: execute in this order)
| Wave | Tasks | Depends on |
|---|---|---|
| 0 | T1 contracts + types + stubs | — |
| RED | `test-writer` writes the locked tests; `red_check.py`; `lock_tests.py lock` | Wave 0 |
| 1 | T2 compose parser + `extraManifestDirs`; T4 `buildSystemDiagram` + `pickSystemDiagram`; T6 client (colouring, accessible name, string) | RED (T6: T1 contract) |
| 2 | T3 `detectComponents` + rule table | T2 |
| 3 | T5 `generate.ts` + `tour.ts` wiring | T2, T3, T4 |

## Tasks

### T1 — Contract, types and stubs (Wave 0)
- **Track:** backend · **Wave:** 0 · **Depends on:** —
- **Goal:** add the optional `components` contract to both vendor copies and the typed stubs the locked tests import, without changing behaviour.
- **Covers:** AC-19, AC-20 (shape side), NFR-5
- **Files owned:** modify: `server/src/vendor/shared/contracts/knowledge.ts`, `client/src/vendor/shared/contracts/knowledge.ts`, `server/src/modules/onboarding/types.ts`, `server/src/modules/onboarding/manifests.ts` (stub `extraManifestDirs` only), `server/src/modules/onboarding/domain/diagram.ts` (stubs only) · create: `server/src/modules/onboarding/domain/components.ts` (stub) · unit tests (free): none
- **Read-only context:** `server/src/vendor/shared/contracts/knowledge.ts:85-155`, `server/src/modules/onboarding/types.ts:130-142`, `server/src/modules/onboarding/domain/lifecycle.ts:69-73`, `server/src/modules/onboarding/manifests.ts:21-49`
- **Steps:** 1. In `knowledge.ts` (server), add `OnboardingComponentKind` (enum: proxy, client, server, auth, database, cache, queue, storage, email) and `OnboardingComponent` (field shapes per Interfaces; `version` nullable, not optional), and add exactly one field `components: z.array(OnboardingComponent).max(12).optional()` to `OnboardingArchitectureSection`; export inferred types like the neighbours. 2. Copy the identical change byte for byte to the client copy; confirm the shared barrel re-exports the new names (Grep how `OnboardingTour` is exported). 3. In `types.ts` add `ComponentEdge`, `DetectedComponents` and the optional `TourInput.components`. 4. Add the stubs with the exact signatures of Interfaces (`detectComponents`, `extraManifestDirs`, `buildSystemDiagram`, `pickSystemDiagram`), bodies `throw new Error('NOT_IMPLEMENTED')`; do not touch `buildDiagram` or `sanitizeLabel`. 5. Run the contracts check and the three typechecks.
- **Insights to read:** —
- **Skills:** `zod`, `onion-architecture`
- **Risk:** high — contract change in two copies; a drift breaks `mcp` typecheck and CI
- **Acceptance:**
  - [T1.A1] cmd: contracts
  - [T1.A2] cmd: typecheck server
  - [T1.A3] cmd: typecheck client
  - [T1.A4] cmd: typecheck mcp
  - [T1.A5] grep: `components: z\.array\(OnboardingComponent\)` in `server/src/vendor/shared/contracts/knowledge.ts` expect =1
  - [T1.A6] grep: `components: z\.array\(OnboardingComponent\)` in `client/src/vendor/shared/contracts/knowledge.ts` expect =1
  - [T1.A7] file: `server/src/modules/onboarding/domain/components.ts` exists
  - [T1.A8] test: `server/test/onboarding-components-contract.test.ts` :: "AC-19"
  - [T1.A9] test: `client/src/test/onboarding-components-contract.test.ts` :: "AC-20"
  - Note: T1.A8 and T1.A9 are verified after RED (the RED gate / first gate run), not at the end of Wave 0, because the locked contract test files are written by `test-writer` after T1 and do not exist yet when T1 finishes. T1.A1 to T1.A7 are the end-of-Wave-0 checks.
- **Verify (local, targeted):** `pnpm typecheck` in `server` and `client`; `npm run typecheck` in `mcp`; `scripts/check-contracts.sh`.

### T2 — Compose parser and extra manifest dirs
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** parse `image` / `build` / `depends_on` per compose service line by line, and choose the ≤ 4 + ≤ 4 extra `<dir>/package.json` directories.
- **Covers:** AC-6, AC-12, AC-13, EC-11, EC-12, EC-13, EC-25
- **Files owned:** create: `server/src/modules/onboarding/domain/compose.ts` · modify: `server/src/modules/onboarding/manifests.ts` · unit tests (free): `server/test/onboarding-compose-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/domain/facts.ts:80-104` (service name scan, reuse its indentation approach), `server/src/modules/onboarding/constants.ts:73`, `server/src/modules/onboarding/manifests.ts:8-49`, `server/src/modules/onboarding/domain/redact.ts` (`redactText`)
- **Steps:** 1. Unit tests first for the parser: list and map `depends_on`, `build` string and nested `context:`, quoted values, `${VAR}` / `&anchor` / `*alias` / `<<:` / over-80-char images, invalid service names (`SERVICE_NAME_RE`). 2. `parseComposeServices(text)`: line-based, service level detected as in `composeServices`; read only `image` (cap 80, ignore when it contains `$`, `&`, `*`, `<<` or fails), `build`, `depends_on`; ignore everything else and never throw. 3. Implement `extraManifestDirs(root, topDirs, chosen)` (it uses the existing `isSafeDir` of `manifests.ts`, no copy of it): take compose files from `root` (`docker-compose.yml|yaml`, `compose.yml|yaml`), `redactText` first, collect build contexts, normalise (strip leading `./` and trailing `/`, skip `.`), keep only `isSafeDir` results, de-duplicate, sort ascending, cap 4; then the first 4 `topDirs` not already in `chosen` or the contexts that pass `isSafeDir`; return contexts then top dirs. 4. Leave `collectManifests` and the allowlist untouched.
- **Insights to read:** —
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — reads repo-controlled paths; a missed rejection would read outside the clone (the port still enforces containment)
- **Acceptance:**
  - [T2.A1] cmd: typecheck server
  - [T2.A2] file: `server/src/modules/onboarding/domain/compose.ts` exists
  - [T2.A3] grep: `readFile|node:fs|from 'fs'` in `server/src/modules/onboarding/domain/compose.ts` expect 0
  - [T2.A4] test: `server/test/onboarding-manifest-dirs.test.ts` :: "AC-12"
  - [T2.A5] test: `server/test/onboarding-manifest-dirs.test.ts` :: "AC-13"
  - [T2.A6] test: `server/test/onboarding-manifest-dirs.test.ts` :: "EC-12"
  - [T2.A7] test: `server/test/onboarding-manifest-dirs.test.ts` :: "EC-25"
  - [T2.A8] cmd: unit server
  - [T2.A9] semantic: the locked parent facts test `server/test/onboarding-facts.test.ts` (`onboarding-generator/AC-1`, `onboarding-generator/AC-6`) stays green and unchanged (risk: normal)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-manifest-dirs.test.ts test/onboarding-compose-internal.test.ts test/onboarding-facts.test.ts` in `server`.

### T3 — `detectComponents` and the closed rule table
- **Track:** backend · **Wave:** 2 · **Depends on:** T2
- **Goal:** the pure detector: closed table → components (kind, name, grounded version, 1-5 valid evidence ids) and rule-based edges.
- **Covers:** AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, NFR-2, NFR-4, EC-1 to EC-8, EC-10, EC-11, EC-13, EC-15, EC-24
- **Files owned:** create: `server/src/modules/onboarding/domain/component-rules.ts` · modify: `server/src/modules/onboarding/domain/components.ts` · unit tests (free): `server/test/onboarding-components-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/domain/facts.ts:153-248` (`Facts.index`, `envNames`, `manifestsRead`), `server/src/modules/onboarding/domain/compose.ts`, `server/src/modules/onboarding/constants.ts:45-47`, `server/src/modules/onboarding/domain/redact.ts`, `server/src/modules/onboarding/types.ts`
- **Steps:** 1. Internal unit tests first (version parsing, table lookups, merge order). 2. `component-rules.ts`: data only; the domain files of this task use only `import type { OnboardingComponent } from '@devdigest/shared'` (no runtime import of the shared enum or zod), so the nine kinds and the kind rank are a local `as const` constant typed against `OnboardingComponent['kind']`; with the table of spec AC-2 (dependency name → kind/name; compose image repo name → kind/name; env prefix → kind/name: `AWS_S3_*`, `SES_*`, `AWS_SES_*`, `JWT_*`, `REDIS_*` from AC-7, plus one `<NAME>_` prefix for each other table entry that has an obvious one, e.g. `RABBITMQ_*`, `KAFKA_*`, `MINIO_*`, `MEMCACHED_*`, `MONGO_*`, `MYSQL_*`, `POSTGRES_*`), ORM table (Prisma, TypeORM, Drizzle, Sequelize, Knex, Mongoose → display name), priority lists for client and server dependencies, kind rank. 3. `components.ts`: redact each manifest text (idempotent), parse `package.json` files (`dependencies` + `devDependencies`), compose files via `parseComposeServices`, env names from `facts.envNames`; at most one client and one server per `package.json` by table priority (`@nestjs/core` suppresses `express` / `fastify`); version helpers: `majorOfRange` (client/server only: strip leading `^ ~ >= v`, take the leading digits, otherwise null) and `majorOfImageTag` (database / cache / queue / storage / proxy from the compose image tag only; `latest`, no tag, digest, garbage → null); final guard `^\d{1,4}(\.\d{1,4})?$`; a driver dependency never yields a version. 4. ORM present → remember the display name for the primary server → database edge label; no database → ORM appears nowhere. 5. Merge by (kind, name) taking the version from the first source in order (root manifest, then other manifests by path ascending); sort by kind rank then name; assign `index`; cap 12 and drop edges to dropped ones. 6. Evidence per component: `manifest:<path>` of its source, `service:<name>` for compose, `dep:<name>` and `dir:<top dir>` only when present in `facts.index`; every id checked against `facts.index`, max 5, a component with none is dropped. 7. Edges: the four rules of AC-9 (service → component mapping as in Requirements review), de-duplicate, drop self-edges, sort by (from, to). 8. No I/O, no throws on malformed JSON or YAML.
- **Insights to read:** —
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — parses untrusted repo content; the output feeds a rendered diagram
- **Acceptance:**
  - [T3.A1] cmd: typecheck server
  - [T3.A2] grep: `NOT_IMPLEMENTED` in `server/src/modules/onboarding/domain/components.ts` expect 0
  - [T3.A3] grep: `from 'node:|from 'fs|drizzle-orm|fastify|from 'zod'` in `server/src/modules/onboarding/domain/components.ts` expect 0
  - [T3.A4] test: `server/test/onboarding-components.test.ts` :: "AC-2"
  - [T3.A5] test: `server/test/onboarding-components.test.ts` :: "AC-3"
  - [T3.A6] test: `server/test/onboarding-components.test.ts` :: "AC-5"
  - [T3.A7] test: `server/test/onboarding-components.test.ts` :: "AC-8"
  - [T3.A8] test: `server/test/onboarding-components.test.ts` :: "AC-9"
  - [T3.A9] test: `server/test/onboarding-components.test.ts` :: "AC-10"
  - [T3.A10] test: `server/test/onboarding-components.test.ts` :: "AC-11"
  - [T3.A11] test: `server/test/onboarding-components-latency.test.ts` :: "NFR-2"
  - [T3.A12] semantic: no code path builds a component from README text, a file or directory name, an endpoint or model output (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-components.test.ts test/onboarding-components-internal.test.ts test/onboarding-components-latency.test.ts` in `server`.

### T4 — `buildSystemDiagram` and `pickSystemDiagram`
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** build the safe Mermaid source for the system diagram and decide system-vs-fallback.
- **Covers:** AC-14, AC-15, AC-16, AC-21, EC-2, EC-9, EC-16
- **Files owned:** modify: `server/src/modules/onboarding/domain/diagram.ts` · unit tests (free): `server/test/onboarding-system-diagram-internal.test.ts`
- **Read-only context:** `server/src/modules/onboarding/domain/diagram.ts:1-66`, `server/test/onboarding-diagram.test.ts:9-32` (the locked node/edge regexes the output must match)
- **Steps:** 1. Internal tests first (hostile names, empty and 24+ char edge labels). 2. `buildSystemDiagram`: header `flowchart LR`; node lines `  n<index>["<label>"]` with label = `sanitizeLabel(name [+ ' ' + version])` (version re-validated with `^\d{1,4}(\.\d{1,4})?$`, otherwise omitted); edge lines `  nA --> nB` or `  nA -->|label| nB`, label passed through `[A-Za-z0-9 ._-]` (other chars → `_`) and cut to 24; no `classDef`, `class`, `style`, `click`, `subgraph`, `:::`, comments. 3. `pickSystemDiagram`: `null` when fewer than 2 components or no edge; else `{ source, components }` with components unchanged (their `index` already equals `n<index>`). 4. Leave `buildDiagram` and `sanitizeLabel` byte-for-byte unchanged.
- **Insights to read:** —
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — label injection into a rendered Mermaid source
- **Acceptance:**
  - [T4.A1] cmd: typecheck server
  - [T4.A2] grep: `NOT_IMPLEMENTED` in `server/src/modules/onboarding/domain/diagram.ts` expect 0
  - [T4.A3] grep: `classDef|click |subgraph|:::` in `server/src/modules/onboarding/domain/diagram.ts` expect 0
  - [T4.A4] test: `server/test/onboarding-system-diagram.test.ts` :: "AC-14"
  - [T4.A5] test: `server/test/onboarding-system-diagram.test.ts` :: "AC-15"
  - [T4.A6] test: `server/test/onboarding-system-diagram.test.ts` :: "AC-16"
  - [T4.A7] cmd: unit server
  - [T4.A8] semantic: the locked parent test `server/test/onboarding-diagram.test.ts` (`onboarding-generator/AC-18`, safe-line check `:24-32`) stays green and unchanged, so `buildDiagram` is not modified (risk: normal)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-system-diagram.test.ts test/onboarding-system-diagram-internal.test.ts test/onboarding-diagram.test.ts` in `server`.

### T5 — Wire detection, extra reads and diagram selection into the runner and the tour
- **Track:** backend · **Wave:** 3 · **Depends on:** T2, T3, T4
- **Goal:** the generation uses the extra manifest dirs, selects the system diagram (success and skeleton), keeps the model out of it, and stores `components`.
- **Covers:** AC-12, AC-13, AC-16, AC-17, AC-18, AC-20, AC-21, AC-22, NFR-3, EC-14, EC-16, EC-17, EC-18, EC-19
- **Files owned:** modify: `server/src/modules/onboarding/generate.ts`, `server/src/modules/onboarding/domain/tour.ts` · unit tests (free): `server/test/onboarding-generate-system-internal.test.ts` (fake ports, pattern of `onboarding-generate-internal.test.ts:68-99`)
- **Read-only context:** `server/src/modules/onboarding/generate.ts:192-217,245-255,267-345`, `server/src/modules/onboarding/domain/tour.ts:62-102`, `server/src/modules/onboarding/domain/grounding.ts:160-178`, `server/src/modules/onboarding/domain/prompt.ts:125-128`, `server/src/adapters/mocks.ts:61-98`
- **Steps:** 1. Internal tests first with fake ports. 2. In the `collectManifests` callback return `[...pkgSel.dirs, ...extraManifestDirs(root, topDirsOf(ranked), pkgSel.dirs)]`; `pkgSel`, `packages_included` and `collectManifests` are unchanged. 3. After `buildFacts`, call `detectComponents({ manifests: collected.read, facts, ranked })` and `pickSystemDiagram`; `system` is the result or null. 4. Diagram: `diagram = system ? { source: system.source, nodes: [] } : buildDiagram(ranked, snap.edges, new Map())`; the request gets `diagramNodes: system ? undefined : diagram?.nodes`; `groundOutput` gets `nodeCount` 0 in system mode; `finalDiagram` is `diagram` in system mode and `buildDiagram(..., grounded.diagramLabels)` otherwise. 5. Pass `components: system?.components` to both `buildTour` calls (skeleton and success). 6. `buildTour`: add `components` to the architecture section only when `input.components` is defined; no other key changes, so tours without it stay deeply equal. 7. Do not add log fields, do not touch `llm-schema.ts`, the prompt or `wiring.ts`.
- **Insights to read:** — (server `INSIGHTS.md` entries mentioning onboarding concern `wiring.ts`, `repository.ts` and job teardown, none of which this task edits)
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — business-critical generation flow; model isolation (AC-17) and log hygiene (AC-22)
- **Acceptance:**
  - [T5.A1] cmd: typecheck server
  - [T5.A2] grep: `detectComponents|pickSystemDiagram|extraManifestDirs` in `server/src/modules/onboarding/generate.ts` expect >=3
  - [T5.A3] semantic: `server/src/modules/onboarding/llm-schema.ts` is absent from the change manifest (`git diff --name-only` of the feature), so the LLM output schema is unchanged (spec AC-17) (risk: high)
  - [T5.A4] test: `server/test/onboarding-system-diagram.it.test.ts` :: "AC-13"
  - [T5.A5] test: `server/test/onboarding-system-diagram.it.test.ts` :: "AC-17"
  - [T5.A6] test: `server/test/onboarding-system-diagram.it.test.ts` :: "AC-18"
  - [T5.A7] test: `server/test/onboarding-system-diagram.it.test.ts` :: "AC-21"
  - [T5.A8] test: `server/test/onboarding-system-diagram.it.test.ts` :: "AC-22"
  - [T5.A9] test: `server/test/onboarding-manifest-dirs.test.ts` :: "AC-12"
  - [T5.A10] cmd: locked
  - [T5.A11] semantic: the locked parent tests stay green and unchanged: `server/test/onboarding-tour.test.ts` (`onboarding-generator/AC-36`, case `:367-369`: a stored tour without `components` is deeply equal after parsing) and `server/test/onboarding-generate.it.test.ts` (`onboarding-generator/AC-12`, `onboarding-generator/AC-22`) (risk: high)
  - [T5.A12] semantic: in system mode no model output (diagram_labels or any other field) reaches the diagram source or `components`, and the LLM request contains no diagram-node block (risk: high)
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/onboarding-generate-system-internal.test.ts test/onboarding-tour.test.ts test/onboarding-tour-internal.test.ts test/onboarding-generate-internal.test.ts test/onboarding-prompt-nodes.test.ts` in `server` (the `*.it.test.ts` files need Docker and run at the gate).

### T6 — Client: colour by kind, accessible name, string
- **Track:** ui · **Wave:** 1 · **Depends on:** T1 (contract type only)
- **Goal:** colour the rendered node borders by kind with CSS variables and give the diagram container `role="img"` plus an accessible name, with no interactive element.
- **Covers:** AC-23, AC-24, AC-25, AC-26, NFR-7, NFR-8, EC-20, EC-22, EC-23
- **Files owned:** modify: `client/src/components/mermaid-diagram/MermaidDiagram.tsx`, `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.tsx`, `client/messages/en/onboarding.json` · create: `client/src/components/mermaid-diagram/helpers.ts`, `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/constants.ts`, `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/helpers.ts` · unit tests (free): `client/src/components/mermaid-diagram/helpers.test.ts`, `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/helpers.test.ts`
- **Read-only context:** `client/src/components/mermaid-diagram/MermaidDiagram.tsx:22-75`, `ArchitectureSection.tsx:29-52`, `ArchitectureSection.test.tsx:9-29` (mock and render pattern), `client/src/vendor/ui/styles.css:15-35`, `client/messages/en/onboarding.json:1-20`
- **Steps:** 1. Helper tests first. 2. `constants.ts`: `import type { OnboardingComponent } from "@devdigest/shared"` only (no value import of the kind enum from shared, which breaks the Next build); `KIND_STROKE_VAR: Record<OnboardingComponent["kind"], string>` map `client → --border-strong`, `server → --accent`, `proxy`/`auth → --warn`, `database`/`cache`/`queue`/`storage`/`email → --ok`. 3. `ArchitectureSection/helpers.ts`: `componentStrokes` (`n<index>` → variable name) and `componentsLabelText` (names with versions, index order, `, ` separated). 4. `mermaid-diagram/helpers.ts`: `applyNodeStroke` accepts only ids matching `^n\d+$`, finds `g[id^="flowchart-<id>-"]` in the container (the trailing `-` keeps `n1` apart from `n10`), sets the stroke of its first `rect|path|polygon|ellipse|circle` child to `var(<name>)` as an inline style with `important` priority, and silently skips a missing node; no hard-coded colour. Put a code comment at `applyNodeStroke` stating that it depends on Mermaid's `flowchart-n<i>-…` node ids and on the server guarantee `components[i].index` = node `n<index>` (spec AC-21), so a Mermaid upgrade or a server index change must re-check it. 5. `MermaidDiagram`: add optional `nodeStroke` and `ariaLabel`; a separate effect (dependencies: render state, `chart`, `JSON.stringify(nodeStroke)`) calls `applyNodeStroke` after the state is `ok`; the container gets `role="img"` and `aria-label` only when `ariaLabel` is given; no tabindex, no handlers. 6. `ArchitectureSection`: when `section.components` is a non-empty array pass `nodeStroke` and `ariaLabel` (`t("architecture.diagramLabel", { components })`); otherwise render exactly as before. Compute both with plain helper calls, not hooks (the component has an early return before JSX). 7. Add `"architecture": { "diagramLabel": "System diagram: {components}" }` at the top level of `onboarding.json`; no other string.
- **Insights to read:** —
- **Skills:** `frontend-architecture`
- **Risk:** normal — presentation only; real Mermaid SVG ids are verified manually
- **Acceptance:**
  - [T6.A1] cmd: typecheck client
  - [T6.A2] test: `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.components.test.tsx` :: "AC-23"
  - [T6.A3] test: `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.components.test.tsx` :: "AC-24"
  - [T6.A4] test: `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.components.test.tsx` :: "AC-25"
  - [T6.A5] test: `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.components.test.tsx` :: "AC-26"
  - [T6.A6] grep: `#[0-9a-fA-F]{3,8}\b|rgb\(` in `client/src/components/mermaid-diagram/helpers.ts` expect 0
  - [T6.A7] grep: `onClick|onMouse|tabIndex|href=` in `client/src/components/mermaid-diagram/MermaidDiagram.tsx` expect 0
  - [T6.A8] grep: `diagramLabel` in `client/messages/en/onboarding.json` expect =1
  - [T6.A9] test: `client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.test.tsx` :: "statement"
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/components/mermaid-diagram src/app/repos/\[repoId\]/onboarding/_components/ArchitectureSection` in `client`.

## Risks
- Real Mermaid node ids or its injected CSS may not accept the inline stroke (jsdom cannot prove it) — mitigation: inline style with `important`, a prefix selector on `flowchart-<id>-`, a silent skip, and the manual check on CookBook_fool (Follow-ups).
- AC-19/AC-20 locked tests are green right after Wave 0 (contract is Wave 0) — mitigation: flag to the main session before `red_check.py`; the other 6 locked files fail on `NOT_IMPLEMENTED` or on assertions.
- The `*.it.test.ts` lane needs Docker; without it AC-13, AC-17, AC-18, AC-21, AC-22 stay UNVERIFIED, never PASS — mitigation: their logic is also covered by the free internal tests of T5 and the unit locks.
- Component-name or version regressions can only come from the closed table — mitigation: T3.A12 semantic check and the AC-2 / AC-15 locked tests.
- The service → component mapping through the build context (assumption in Requirements review) could add edges the user does not expect — mitigation: only an unambiguous single client/server component is mapped; confirm or drop at plan approval.
- Locked parent tests are untouched; `buildDiagram`, `llm-schema.ts`, `collectManifests` and `wiring.ts` are not modified — verified by T5.A3 and the parent tests in the gate.

## Follow-ups
- MANDATORY before merge: manual check on CookBook_fool with a real Mermaid render (the stroke reaches the real SVG nodes, node ids `flowchart-n<i>-…` match, colours readable in both themes); jsdom cannot prove it. The existing parent e2e flow is unchanged.
- Docs: `server/README.md` / `client/README.md` onboarding diagram description, only if it mentions directory-based nodes (`doc-writer`).
- The prose-aware prompt block (spec Q6) stays deferred.

## Proposed extras (not planned)
- A `components` count in the generation log line (spec AC-22 allows it).
- Showing the ORM name as an edge label in the accessible name.

## Open questions / assumptions
- Compose service → component mapping through the build context's `package.json` (AC-9.4 gap) — default assumed: implement as described in Requirements review; drop it if the user wants image-only mapping.
- Version output is the major only (AC-3 examples) — default assumed: major only.
- RESOLVED (user/coordinator, recommended default): compose service -> component mapping = image first, else the single unambiguous client/server component of `<build context>/package.json` (see Requirements review).
- RESOLVED (user/coordinator, recommended default): the contract regression locks (`server/test/onboarding-components-contract.test.ts`, `client/src/test/onboarding-components-contract.test.ts`) are green right after Wave 0; the `red_check.py` exemption is accepted for these two files only.
- Which `.env.example` prefixes beyond the four named by AC-7 — default assumed: only prefixes of the table entries listed in AC-2 (S3, SES, JWT, Redis, plus the same names for RabbitMQ, Kafka, MinIO, Postgres, MySQL, Mongo, Memcached where an obvious `<NAME>_*` prefix exists).
