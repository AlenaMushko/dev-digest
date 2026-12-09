# Spec: Onboarding Architecture card — system diagram (components, technologies, versions)
Spec ID: system-diagram
Parent: onboarding-generator
Created: 2026-12-09
Status: approved
Supersedes: none

## Problem and user

**User:** a developer joining a repository who opens the Architecture card of the onboarding tour (`onboarding-generator`) and expects a picture of the *system* (client, server, auth, database, cache, queue, cloud storage, e-mail, proxy), not a map of folders.

**Today (current state, cited):**
- The diagram is built from top-level directories of ranked files and import edges between them (`server/src/modules/onboarding/domain/diagram.ts:20-66`, parent `onboarding-generator/AC-18`). Labels are the directory name or a model label (`diagram.ts:64`, `server/src/modules/onboarding/llm-schema.ts:29`).
- For the user's test repo CookBook_fool (NestJS + Prisma in `backend/`, React in `fe/`, docker-compose with `app` / `web` / `db` Postgres, README mentioning S3 / SES / JWT) this renders two disconnected boxes "Frontend (fe)" and "Backend (backend)". This is the user's description; the two current-state screenshots (`Screenshot 2026-12-09 at 14.20.01.png`, `…14.24.54.png`) could not be opened by this run (Open questions Q9).
- Facts do not carry what a system picture needs:
  - dependency names come only from the ROOT `package.json` (`server/src/modules/onboarding/domain/facts.ts:189-194`);
  - compose services are names only, with no image, build context or `depends_on` (`facts.ts:81-104`);
  - env names come from `.env.example` only (`facts.ts:220`).
- `backend/package.json` and `fe/package.json` are not read when the repo declares no workspaces: `<dir>/package.json` is read only for dirs chosen by `selectWorkspaceDirs` (`generate.ts:193-201`, `manifests.ts:42-47`). NestJS, Prisma, S3, SES and JWT therefore exist today only as model prose, with no deterministic fact.
- HTTP endpoints are extracted only for Fastify/Express-style calls (`server/src/adapters/codeindex/extract.ts:179-180`), so a NestJS repo has none.
- The client renders `section.diagram` through `MermaidDiagram` (`client/src/app/repos/[repoId]/onboarding/_components/ArchitectureSection/ArchitectureSection.tsx:45-49`; `securityLevel: "strict"`, `client/src/components/mermaid-diagram/MermaidDiagram.tsx:37`).

**Design (target):** `design: Screenshot 2026-12-08 at 23.36.11.png` and `design: Screenshot 2026-12-09 at 14.32.20.png`: a left-to-right schema `client → server.ts → middleware → redis / api → postgres`, monospace labels in rounded boxes, borders coloured by kind (client grey, server blue, middleware amber, data stores green), arrows between boxes. There is no legend, no side panel, no hover or click behaviour. The user explicitly does NOT want hover/click interactivity or a file-list panel (both were tried and reverted in this session).

**Why now:** the Architecture card is the first thing a new developer reads, and for a typical full-stack repo it says nothing about the system.

**Packages affected:** `server` (onboarding module only, no repo-intel change), `client` (Architecture card), both byte-identical `knowledge.ts` copies (`server/src/vendor/shared/contracts/knowledge.ts`, `client/src/vendor/shared/contracts/knowledge.ts`). No DB migration (the tour is stored JSON in `onboarding.json`).

**Relation to the sealed parent (`onboarding-generator`, approved).** This sub-feature adds requirements and amends these parent ACs only where stated; the parent file is not edited:

| Parent AC | Amendment | Here |
|---|---|---|
| AC-1 (fixed allowlist, `<dir>/package.json` only for AC-5 dirs) | also `<dir>/package.json` for compose build contexts and top-scoring top-level dirs | AC-12, AC-13 |
| AC-18 (diagram from top-level directories) | applies only as the fallback; when components are detected the diagram is the system diagram | AC-14, AC-16 |
| AC-22 (skeleton diagram has directory labels) | the skeleton shows the system diagram when components are detected | AC-18 |
| AC-14 / AC-18 (model may label diagram nodes) | in system-diagram mode model labels are discarded | AC-17 |
| AC-35 (contract replaced, explicit nulls) | one new OPTIONAL field `components` on the architecture section | AC-19 |
| AC-37 (diagram via `MermaidDiagram`) | node borders coloured by kind, accessible name | AC-24, AC-26 |

No locked test needs weakening and no `Supersedes` is needed (see Verification, "Locked tests").

## Goals / Non-goals

**Goals**
1. For a repo whose manifests reveal at least two components joined by at least one rule or compose edge, the Architecture diagram is a system diagram: boxes are technologies (with a version where grounded), arrows are connections (AC-1 to AC-16).
2. Nothing in it is fabricated or model-written: labels come from a closed table plus a strictly validated version; every node cites existing fact ids; every edge comes from a closed rule or compose `depends_on` (AC-2, AC-9, AC-10, AC-15, AC-17).
3. Otherwise the parent's directory diagram is shown unchanged (AC-16).
4. Stored tours without the new field still parse and render (AC-20, AC-25).
5. Boxes are distinguished by kind in the style of the target design, with no interactivity (AC-23, AC-24).
6. Bounds hold: ≤ 40 successful manifest reads in total, ≤ 12 nodes (NFR-1).

**Non-goals**
- Hover, click, tooltip, side panel, file list, legend or any interaction on the diagram (the user's explicit decision).
- Changes to repo-intel, the indexer, `extract.ts` (NestJS decorator parsing), or hotness.
- Parsing `schema.prisma`, Dockerfiles, Kubernetes, Terraform or lockfiles; reading env VALUES; detecting components from README text, file or directory names.
- An API version (`/v1`) or any version not stated in a manifest range or an image tag.
- Changing the LLM output schema, the system prompt text, or the architecture prose generation (a prose-aware component block in the prompt is deferred, Q6).
- Changing `buildDiagram` (onboarding-generator/AC-18) or the Mermaid theme.
- Backfilling stored tours; they get the new diagram on the next Regenerate.
- Run-locally steps for the new manifests (onboarding-generator/AC-6 is unchanged).

## User stories

- **US-1** As a new developer, I want the Architecture card to show the system (client, server, auth, database, cache, queue, storage, e-mail, proxy) with technologies and versions and how they connect, so that I understand the system at a glance.
- **US-2** As a new developer, I want every box and arrow to come from the repo's manifests, so that I can trust the picture.
- **US-3** As a new developer of a repo where too little is detected, I want the card to still show a diagram, so that it is never worse than today.
- **US-4** As a workspace owner, I want repo text and model output unable to inject into the diagram or the stored tour, so that a hostile repo cannot steer it (parent US-6).
- **US-5** As a user with an already generated tour, I want it to keep opening and rendering, so that nothing breaks before I regenerate.
- **US-6** As a new developer, I want boxes coloured by kind and readable by assistive technology, with nothing to click, so that the schema stays simple and accessible.

## Acceptance criteria (EARS)

### Component detection (server, pure domain)

- **AC-1** (US-1, US-2) WHEN a generation builds its facts, the onboarding service shall compute components with a pure function `detectComponents` over the read manifests (after redaction, onboarding-generator/AC-59), the facts object and the ranked files, doing no I/O and no LLM call. Each component has `kind` ∈ `proxy` | `client` | `server` | `auth` | `database` | `cache` | `queue` | `storage` | `email`, a display `name`, a `version` (string or null) and `evidence[1..5]`.
- **AC-2** (US-2, US-4) The detector shall map a source to a component only through a closed rule table in the domain module, from exactly these sources: (a) dependency names in `dependencies` and `devDependencies` of the root and of every read `<dir>/package.json`; (b) the repository name of a compose service `image`; (c) `.env.example` variable NAMES. A dependency, image or variable that is not in the table shall create no component. README text, file names, directory names, endpoints and LLM output shall never create a component.
  - The table shall at least cover:
    - client: React, Next.js, Vue, Angular, Svelte;
    - server: NestJS, Express, Fastify, Koa;
    - database: PostgreSQL, MySQL, MariaDB, MongoDB;
    - cache: Redis, Memcached;
    - queue: RabbitMQ, Kafka, BullMQ;
    - storage: AWS S3, MinIO;
    - email: AWS SES, Nodemailer;
    - auth: JWT (`jsonwebtoken`, `@nestjs/jwt`, `passport-jwt`), Passport;
    - proxy: nginx, Traefik, Caddy.
  - Further entries need no spec change if AC-2 to AC-4 and AC-15 hold.
- **AC-3** (US-2) The detector shall take a `version` only from (a) the semver range of the framework's own dependency, for `client` and `server` components (`^10.3.1` → `10`, `~18.2` → `18`), or (b) the tag of a compose image, for `database`, `cache`, `queue`, `storage` and `proxy` components (`postgres:16-alpine` → `16`). It shall keep only the leading numeric major (optionally `.minor`) and set `version = null` unless the result matches `^\d{1,4}(\.\d{1,4})?$`. A version shall never be derived from a client-driver dependency range (`pg ^8` shall not give PostgreSQL 8), from `latest`, `*`, `workspace:*`, a git URL or an image without a numeric tag.
- **AC-4** (US-1) The detector shall yield at most one `client` and at most one `server` component per read `package.json`, chosen by table priority; WHEN `@nestjs/core` is present, `express` and `fastify` of the same manifest shall not create a separate server component.
- **AC-5** (US-1) WHEN a server-side dependency of a known ORM (Prisma, TypeORM, Drizzle, Sequelize, Knex, Mongoose) is found, the detector shall NOT create a node for it; it shall record the ORM display name as the label of the edge from the primary server to a database component. IF no database component exists, THEN the ORM shall appear nowhere in the diagram.
- **AC-6** (US-1, US-2) The detector shall read from a compose file only, per service: `image`, `build` (string form or `context`), and `depends_on` (list form or map form), line-based, from text already redacted, with the image string capped at 80 characters and the service name validated by `SERVICE_NAME_RE` (`server/src/modules/onboarding/constants.ts:73`). An image that does not parse (variable interpolation, YAML anchor, over 80 characters) shall be ignored without error.
- **AC-7** (US-1, US-4) The detector shall use `.env.example` variable NAMES only (onboarding-generator/AC-3): a name matching a closed prefix rule (for example `AWS_S3_*` → AWS S3, `SES_*` / `AWS_SES_*` → AWS SES, `JWT_*` → JWT, `REDIS_*` → Redis) creates a component of that kind with `version = null`. Values are never read.
- **AC-8** (US-1) The detector shall merge sources into one component per (`kind`, `name`), and order components by kind rank (`proxy`, `client`, `server`, `auth`, `database`, `cache`, `queue`, `storage`, `email`) then `name` ascending. Node index is the position in that order (`n0…`). IF more than 12 components remain, THEN only the first 12 shall be kept and edges to dropped ones removed. For a merged component the version shall come from the first source in the order: root manifest, then other manifests by path ascending.
- **AC-9** (US-1, US-2) The detector shall produce directed edges only from these rules, then de-duplicate, drop self-edges, and sort by (from, to):
  1. each `client` → the primary server (the first `server` in AC-8 order);
  2. the primary server → each `auth`, `database`, `cache`, `queue`, `storage` and `email` component;
  3. each `proxy` → each `client` and `server`;
  4. compose `depends_on`: service A depends on service B, where both map to different components → edge A → B.

  An edge shall exist only between two kept components. The edge label shall be the ORM name (AC-5) for primary server → database, otherwise empty.
- **AC-10** (US-2) The detector shall give every component 1 to 5 evidence ids that exist in `facts.index`: `manifest:<path>` of the file the component was found in, `service:<name>` for a compose service, and `dep:<name>` or `dir:<name>` where the index contains it (the index holds `dep:` only for ROOT dependencies, `facts.ts:236`). An id absent from the index shall never be emitted, and a component left with no valid evidence shall be dropped.
- **AC-11** (US-2) WHEN the same manifests, facts and ranked files are given twice, the components, the edges and the diagram source shall be identical (extends onboarding-generator/AC-7).

### Extra manifest reads (amends onboarding-generator/AC-1)

- **AC-12** (US-1) WHEN the manifests are collected, the onboarding service shall, after the workspace dirs of onboarding-generator/AC-5, request `<dir>/package.json` for additional directories, in this order: (1) at most 4 compose `build` context directories, path ascending; (2) at most 4 top-level directories of ranked files by descending summed score (`topDirsOf`, `generate.ts:97-107`) that are not yet chosen. The union is returned through the existing `chooseDirs` callback (`generate.ts:195-201`); the allowlist itself and the `collectManifests` limits are unchanged.
- **AC-13** (US-2, US-4) The extra reads shall use only `readContainedText` through the existing `ManifestReader` port, accept only directories that pass `isSafeDir` (`manifests.ts:10-13`; so `..`, absolute paths and quote characters are rejected and `./x` is normalised to `x`), and be subject to onboarding-generator/AC-4 (32 KiB, UTF-8, symlink containment, skip reason recorded). The number of SUCCESSFUL reads per generation shall stay ≤ 40 (`MAX_FILES_READ`, `constants.ts:39`); at most 8 extra read attempts are added to the existing ≤ 41 (21 allowlist + 20 workspace).

### Diagram (server)

- **AC-14** (US-1) WHEN the system diagram is used, the onboarding service shall build the Mermaid source in a pure function `buildSystemDiagram` as: the header `flowchart LR`; one line `nI["<label>"]` per component; one line `nA --> nB` or `nA -->|<label>| nB` per edge. It shall emit no `classDef`, `class`, `style`, `click`, `subgraph`, `:::` or comment line, and no shape other than the quoted rectangle. `buildDiagram` (onboarding-generator/AC-18) shall be unchanged.
- **AC-15** (US-4) A node label shall be the closed-table display name, plus a space and the validated version when `version` is not null, passed through `sanitizeLabel` (`diagram.ts:10-12`). An edge label shall be a closed-table ORM name passed through the allowlist `[A-Za-z0-9 ._-]`, at most 24 characters. No string taken from a repo (image tag, dependency range, env name, service name, directory) shall appear in a label other than a version that matches the AC-3 pattern.
- **AC-16** (US-3) The onboarding service shall use the system diagram only WHEN at least 2 components and at least 1 edge exist. IF fewer, THEN it shall build the onboarding-generator/AC-18 directory diagram exactly as today, and the section shall carry no `components`.

### Model isolation (server)

- **AC-17** (US-4) WHILE the system diagram is used, the onboarding service shall (a) not apply `diagram_labels` from the model, (b) not send a diagram-node block to the model (`diagramNodes` undefined in `buildOnboardingRequest`, `generate.ts:273`), and (c) keep `components`, labels and edges free of any model output. The LLM output schema (`llm-schema.ts`) shall not change.
- **AC-18** (US-3) WHEN the LLM request fails or is not made (onboarding-generator/AC-22, onboarding-generator/AC-63), the skeleton architecture section shall carry the same deterministic system diagram and `components` as a successful generation would, WHERE components were detected.

### Contract (both copies)

- **AC-19** (US-1) The `OnboardingArchitectureSection` contract (`knowledge.ts:108-114`) shall gain exactly one field, `components`, an OPTIONAL array (`.optional()`, no `.default`) of `OnboardingComponent = { index: int 0..11, kind: enum of the nine kinds, name: string ≤ 60, version: string ≤ 20 | null (explicit null), evidence: string[1..5] }`, byte-identical in `server/src/vendor/shared` and `client/src/vendor/shared`; `scripts/check-contracts.sh` shall pass and the `mcp` typecheck shall stay green. All existing fields keep their current required/nullable shape. (The optional array is a deliberate exception to the explicit-null convention; see Open questions Q10.)
- **AC-20** (US-5) WHEN a stored tour has no `components`, parsing shall succeed and `parseStoredTour` shall return a value deeply equal to the input with no key added (onboarding-generator/AC-36; the locked case `server/test/onboarding-tour.test.ts:367-369`). IF a present `components` is invalid (unknown kind, more than 12, bad evidence), THEN `tour` shall be `null` as for any invalid stored JSON (onboarding-generator/AC-36).
- **AC-21** (US-1) The onboarding service shall emit `components` only WHEN the system diagram is used, and every `components[i].index` shall equal the node index `nI` of the same component in `diagram`; `components` shall be absent WHEN the directory diagram is used.

### Security and observability (server)

- **AC-22** (US-4) The server shall log no component name, image, version, evidence id or env name; the generation log line may carry at most the integer count of components (onboarding-generator/AC-53).

### UI (client)

- **AC-23** (US-6) The Architecture card shall render the diagram through the existing `MermaidDiagram` with no interactive element inside or next to it: no button, link, `tabindex`, click or hover handler, no side panel and no file list.
- **AC-24** (US-6) WHERE `components` is present, the client shall, after the diagram renders, set the border (stroke) of the rendered node `n<index>` to a CSS variable by kind: `client` → `--border-strong`; `server` → `--accent`; `proxy` and `auth` → `--warn`; `database`, `cache`, `queue`, `storage`, `email` → `--ok` (`client/src/vendor/ui/styles.css:15-35`). IF a node element is not found, THEN it shall be skipped without error. No hard-coded colour shall be used and no Mermaid `classDef` shall be added to the source. (Subject to Q1.)
- **AC-25** (US-5) WHERE `components` is absent, the client shall render the diagram exactly as before, with no colouring and no error.
- **AC-26** (US-6) WHERE `components` is present, the diagram container shall have `role="img"` and an accessible name from the i18n key `onboarding.architecture.diagramLabel` (in `client/messages/en/onboarding.json`) that lists the component names and versions in index order; the kind shall never be conveyed by colour alone, because every box carries its technology name. (Subject to Q7.)

## Edge cases

| ID | Situation | Expected behaviour | Covering AC |
|---|---|---|---|
| EC-1 | CookBook-shaped repo: `backend/` NestJS + Prisma, `fe/` React, compose `app`/`web`/`db` (`postgres:16`), `.env.example` with `AWS_S3_BUCKET`, `SES_REGION`, `JWT_SECRET` | nodes React, NestJS, JWT, PostgreSQL 16, AWS S3, AWS SES; edges React → NestJS → each of the rest; the NestJS → PostgreSQL edge is labelled Prisma | AC-1, 4, 5, 7, 9, 12 |
| EC-2 | Image tag `postgres:"]x` or `postgres:latest` | PostgreSQL node with no version; label stays a closed name | AC-3, 15 |
| EC-3 | Driver `pg ^8.11` and image `postgres:16` | label `PostgreSQL 16`, never `8`; with the driver only, no version | AC-3 |
| EC-4 | Dependency `workspace:*`, `latest`, `*` or a git URL for a framework | node without version | AC-3 |
| EC-5 | ORM dependency but no database component | no node, no edge label, ORM absent | AC-5 |
| EC-6 | Monorepo with two React clients (`fe`, `admin`) | one `React` node (merged); an edge to the primary server | AC-8, 9 |
| EC-7 | Two different client frameworks | two client nodes, both with an edge from the primary server | AC-8, 9 |
| EC-8 | `@nestjs/core` with `express` in the same manifest | one server node (NestJS) | AC-4 |
| EC-9 | Only one component, or components but no edge (for example Redis + PostgreSQL, no server) | directory diagram, no `components` | AC-16, 21 |
| EC-10 | More than 12 components | first 12 in kind order; edges among kept only | AC-8 |
| EC-11 | Compose `image: ${PG_IMAGE}`, YAML anchor, `extends`, or an image longer than 80 characters | image ignored, no error | AC-6 |
| EC-12 | Compose `build: ../outside` or `/etc`, or a context containing `"`/`]` | directory not read | AC-13 |
| EC-13 | `depends_on` names an unknown service or two services of one component | ignored, no self-edge | AC-9 |
| EC-14 | A manifest is over 32 KiB, a symlink out of the clone, or not UTF-8 | skipped with its reason; components built from the rest | AC-13 |
| EC-15 | An image, env name or dependency string looks like a secret | redacted before parsing, so it matches no table entry | AC-1, 2 |
| EC-16 | Model returns `diagram_labels` with `x"]; click n0 call alert(1)` | discarded; the diagram source is unaffected | AC-17, 15 |
| EC-17 | LLM fails, no key, or input too large | skeleton carries the same system diagram | AC-18 |
| EC-18 | Index not `full` or no ranked files | components still built from manifests; only compose contexts are read as extra dirs | AC-12, 16 |
| EC-19 | Non-JS repo (python + compose with nginx + postgres) | no server, so no edge; directory diagram (or none) per the parent | AC-16 |
| EC-20 | Stored tour from before this feature | opens, renders uncoloured as before | AC-20, 25 |
| EC-21 | Stored `components` invalid | `tour = null`, no throw | AC-20 |
| EC-22 | Mermaid fails to render | card shows no diagram and no error (parent EC-24) | `onboarding-generator/AC-37` |
| EC-23 | A node element is missing from the SVG (a mock, a future Mermaid change) | colouring skipped silently | AC-24 |
| EC-24 | The same inputs twice | identical components, edges and source | AC-11 |
| EC-25 | Extra reads of non-existent `<dir>/package.json` | recorded in `manifests_skipped` as `not_found` (at most 8 extra entries); never in `manifests_read` | AC-13 |

## Non-functional requirements

- **NFR-1 Bounds:** ≤ 40 successful manifest reads per generation (the existing `MAX_FILES_READ`); extra attempts ≤ 8; components ≤ 12 and therefore nodes ≤ 12; node label ≤ 60 chars; edge label ≤ 24 chars; evidence ≤ 5 ids per component; compose parse reads only `image`, `build`, `depends_on` per service.
- **NFR-2 Latency:** on the parent NFR-1 reference fixture (40 manifests of 32 KiB) `detectComponents` plus `buildSystemDiagram` p95 ≤ 100 ms (unit benchmark, 20 runs after 2 warm-ups). The parent's deterministic-phase budget (p95 ≤ 5 s) is unchanged.
- **NFR-3 Cost:** no additional LLM request and no change of the LLM schema. The extra `package.json` files enter the prompt only as excerpts under the onboarding-generator/AC-13 budget (≤ 24,000 counted tokens, shedding unchanged).
- **NFR-4 Determinism:** components, edges and diagram source are reproducible (AC-11).
- **NFR-5 Contract compatibility:** one optional field; stored tours without it parse unchanged; no migration; `json` stays ≤ 256 KiB (parent NFR-9; 12 components add < 4 KiB).
- **NFR-6 Security:** zero model-originated and zero repo-originated free text in the diagram (AC-15, AC-17).
- **NFR-7 Accessibility:** kind is conveyed by the technology name as well as colour; the container has an accessible name (AC-26); colours come from CSS variables of both themes. The Mermaid theme itself is fixed to `dark` today (`MermaidDiagram.tsx:37`) and is not changed here.
- **NFR-8 i18n:** the only new UI string is `onboarding.architecture.diagramLabel` in `client/messages/en/onboarding.json`.
- **NFR-9 Observability:** logs carry no component text (AC-22).

## Dependencies and rollout

1. **Contract first:** add `OnboardingComponent` and the optional `components` to `knowledge.ts` in both vendor copies; `scripts/check-contracts.sh` green; `mcp` `npm run typecheck`.
2. **Server:** `domain/components.ts` (detector), `buildSystemDiagram` in `domain/diagram.ts`, `chooseDirs` extension and diagram selection in `generate.ts`, `components` passthrough in `domain/tour.ts` (`TourInput.components` optional so existing builders and locked tests compile unchanged).
3. **Client:** `ArchitectureSection` and `MermaidDiagram` (optional node-colour hook), the new string.
4. **Migration:** none. **Flag:** none. **Backfill:** none; existing tours keep the directory diagram until Regenerate.
5. **Backward compatibility:** old clients ignore the new field (Zod object strips unknown keys); new clients accept old tours (AC-25). MCP unaffected (types-only import).
6. **Rollback:** revert client, then server; stored `components` of tours already written is ignored by older code.
7. **Docs:** update the onboarding diagram description in `server/README.md` / `client/README.md` only if it mentions directory-based nodes.

## Verification

Locked tests that must stay green unchanged: `server/test/onboarding-diagram.test.ts` (node/edge regexes `:9-10`, safe-line check `:24-32`), `onboarding-security.it.test.ts` (`:359`, `:421-430`), `onboarding-generate.it.test.ts` (`:284`), `onboarding-contract.test.ts` (`:15`, `:73`), `onboarding-tour.test.ts` (`:367-369`), `onboarding-facts.test.ts` (`:75-93`), `onboarding-prompt-nodes.test.ts`, and on the client `OnboardingView.test.tsx`, `OnboardingView.actions.test.tsx`, `ArchitectureSection.test.tsx`. The design keeps them valid: `flowchart LR`, quoted-rectangle node lines and `-->` / `-->|label|` edge lines match their regexes; `buildDiagram` and the LLM schema are untouched (the mock LLM validates fixtures against that schema, `server/src/adapters/mocks.ts:94-98`); `components` and `TourInput.components` are optional; the existing integration fixtures have at most one detectable component and so use the fallback.

| AC | Level | Where | Fixture / precondition |
|---|---|---|---|
| AC-1 | unit | server `test/onboarding-components.test.ts` | manifests + facts + ranked; asserts shape and no I/O (pure call) |
| AC-2 | unit | server | unknown dep/image/env names; README text containing "S3", "Redis" creates nothing |
| AC-3 | unit | server | ranges `^10.3.1`, `~18.2`, `workspace:*`, `latest`; tags `16-alpine`, `latest`, `"]x`; `pg ^8` + `postgres:16` |
| AC-4 | unit | server | manifest with `@nestjs/core` + `express` + `fastify`; two clients in one manifest |
| AC-5 | unit | server | Prisma with and without a database |
| AC-6 | unit | server | compose fixtures: list and map `depends_on`, `build` string and `context`, `${VAR}` image, anchors |
| AC-7 | unit | server | `.env.example` with `AWS_S3_BUCKET=secretvalue`, `SES_REGION`, `JWT_SECRET`; value absent everywhere |
| AC-8 | unit | server | duplicates, 14 components, ordering and index assignment |
| AC-9 | unit | server | each rule, `depends_on` edge, self-edge, dropped endpoint |
| AC-10 | unit | server | evidence ids all present in `facts.index`; absent id dropped; no valid evidence drops the component |
| AC-11 | unit | server | same inputs twice, deep-equal |
| AC-12 | unit | server (`collectManifests` with a spy reader through the `generate.ts` callback) | compose contexts + ranked top dirs; order and caps 4 + 4 |
| AC-13 | integration | server `*.it.test.ts`, temp clone | `build: ../x`, `/etc`, oversized and symlinked `backend/package.json`; successful reads ≤ 40 with 20 workspaces; `manifests_skipped` entries |
| AC-14 | unit | server `buildSystemDiagram` | every line matches the locked node/edge regexes; header `flowchart LR`; no forbidden keyword |
| AC-15 | unit | server | hostile version/tag/env/service names; 24-char edge label cap; 60-char node label cap |
| AC-16 | unit | server | 0 and 1 component; 2 components with no edge; 2 with an edge; fallback output equals today's `buildDiagram` |
| AC-17 | integration | server, mock LLM | mock returns `diagram_labels` with `x"]; click …`; labels discarded; request has no node block |
| AC-18 | integration | server | LLM throws / `ConfigError` with a CookBook-shaped clone; skeleton diagram equals the success diagram |
| AC-19 | unit | server and client contract tests, `scripts/check-contracts.sh` | valid / invalid `components`; identical copies |
| AC-20 | unit | server and client | old stored tour without `components`; invalid `components` gives `tour = null`; deep equality with no key added |
| AC-21 | unit | server | index to node mapping; absent in fallback |
| AC-22 | integration | server | captured logger output scanned for fixture component names |
| AC-23 | unit | client ArchitectureSection | rendered container has no button, link, `tabindex`, handlers or extra panel |
| AC-24 | unit | client | mocked Mermaid returns an SVG with `flowchart-n0-…`-style node groups; border var per kind; missing node tolerated |
| AC-25 | unit | client | tour without `components` |
| AC-26 | unit | client | accessible name content and the i18n key |
| (e2e smoke) | e2e | `e2e/` deterministic flow | existing parent flow; this sub-feature adds no AC of its own |
| (quality) | manual | local stack, CookBook_fool, real Mermaid | the real SVG node ids accept the border colour; colours readable; not deterministic in jsdom, so not an AC |

## Inputs and provenance

| Input | Source | Owner module | Format / contract | Trust |
|---|---|---|---|---|
| Root and `<dir>/package.json` (deps, devDeps) | clone via `readContainedText` | server onboarding (`manifests.ts`) | JSON ≤ 32 KiB | **untrusted** (repo content) |
| Compose `image`, `build`, `depends_on` | clone via `readContainedText` | server onboarding | YAML text ≤ 32 KiB, line-parsed | **untrusted** |
| `.env.example` names | clone via `readContainedText` | server onboarding | names only (onboarding-generator/AC-3) | **untrusted**, values discarded |
| Ranked files / top dirs | repo-intel snapshot `getOnboardingSnapshot` | server repo-intel facade (unchanged) | `ScoredFile[]` | derived from untrusted repo |
| Facts index | `buildFacts` | server onboarding | `FactIndex` | derived |
| Rule table and display names | domain constant | server onboarding | code | trusted |
| Components + system diagram | `detectComponents`, `buildSystemDiagram` | server onboarding domain | `OnboardingComponent[]`, Mermaid string | derived; label text from the closed table plus a validated numeric version |
| Tour JSON | `onboarding` table (unchanged) | server onboarding repository | `OnboardingTour` with optional `components` | trusted record |
| Tour for the page | `GET /repos/:id/onboarding` (unchanged route) via the onboarding hook | client | `OnboardingState` | rendered as Mermaid (strict) and text |
| LLM output | `completeStructured` | server | unchanged schema | **untrusted**; not used for the diagram |
| MCP | none | mcp | types-only import | n/a |

## Untrusted inputs

- **Manifests, compose, `.env.example`** are attacker-controllable by any commit.
  - Text passes onboarding-generator/AC-59 redaction before parsing and is read only through `readContainedText` (size, UTF-8, containment, AC-13).
  - The extra directories pass `isSafeDir`; a hostile directory or context name is never read and never rendered.
  - A repo-controlled string is never copied into a label: names come from the closed table; the only repo-derived label part is a version that matches `^\d{1,4}(\.\d{1,4})?$` (AC-3, AC-15). Edge labels come from the table too.
  - The Mermaid source contains only quoted labels, `n<int>` ids and `-->`; rendering stays `securityLevel: "strict"`.
- **LLM output** is not an input to the system diagram or `components` (AC-17). Parent AC-50/AC-51 (`<untrusted>` blocks, injection tests) continue to apply to the prompt and the other sections.
- **Stored JSON** is validated by the contract on every read (AC-19, AC-20).
- **Logging:** no component text (AC-22).

## Decisions

Resolved at approval on 2026-12-09: the user approved this spec with the defaults below (default = option a unless stated).

1. **Q1 Colour nodes by kind.** (a, default) In scope: client-side colouring of rendered nodes by kind with CSS variables, no `classDef` (AC-24). (b) Non-goal: all boxes use the default Mermaid style. (c) Mermaid `classDef`/`class` lines: rejected, because the locked regexes in `onboarding-diagram.test.ts:24-32` and `onboarding-security.it.test.ts:421-430` would fail and need a documented relock.
2. **Q2 Versions.** (a, default) Major version from the framework dependency range (client/server) or the compose image tag (data stores, proxy); never from a driver dependency (AC-3). (b) No versions. (c) Exact versions from lockfiles: non-goal (lockfiles are not read, AC-2).
3. **Q3 Depth of extra manifest reads.** (a, default) ≤ 4 compose build contexts + ≤ 4 top-level dirs by score, one `package.json` each, total successful reads still ≤ 40 (AC-12). (b) Compose contexts only. (c) No extra reads; deps from root only (CookBook would show almost nothing).
4. **Q4 Minimum for the system diagram.** (a, default) ≥ 2 components and ≥ 1 edge, else the parent directory diagram (AC-16). (b) ≥ 2 components regardless of edges (may show disconnected boxes, the original problem). (c) Show no diagram when nothing is detected.
5. **Q5 Detection from README text, `schema.prisma`, Dockerfile, NestJS decorators.** Default: non-goal (ungrounded or out of scope). The README mentions of S3 / SES / JWT in CookBook appear only if `.env.example` or dependencies show them.
6. **Q6 Prose-aware prompt.** Whether the architecture prose should receive the detected components (a new prompt block). Default: defer; this spec leaves the LLM request unchanged (AC-17, NFR-3).
7. **Q7 UX improvements.** (a, default) Accessible name of the diagram (AC-26): in scope. (b) Legend of colours: non-goal (names carry the meaning). (c) A "detected from" tooltip: non-goal (no hover).
8. **Q8 Extra excerpts.** The new `package.json` files also enter the prompt as excerpts (existing flow, shed lowest-score first by onboarding-generator/AC-13). Default: yes. Alternative: exclude them from the prompt, at the cost of less context for the prose.
9. **Q9 Current-state screenshots.** `Screenshot 2026-12-09 at 14.20.01.png` and `…14.24.54.png` do not exist at the given paths (a Glob of the Desktop found no `Screenshot 2026-12-09*` file), so the requirements use the user's description plus the two target images. Re-supply them if they show anything else.
10. **Q10 Optional field.** `components` is `.optional()`, not an explicit null or `.default([])`, because the locked case `onboarding-tour.test.ts:367-369` compares the parsed stored tour with `toEqual` and a required field would invalidate every stored tour (onboarding-generator/AC-36). Default: keep optional; confirm that this one exception to the explicit-null convention is accepted.

## Open questions

None.
