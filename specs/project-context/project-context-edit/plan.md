# Plan: Project Context — edit an existing document (Preview | Edit)
Plan for: project-context-edit
Spec: specs/project-context/project-context-edit/spec.md
Created: 2026-12-09
Status: approved
Mode: standard
Execution: single-agent — (a) два незалежні треки backend/ui з неперетинними файлами: так; (b) > 6 задач: так (7); (c) пріоритет wall-clock над токенами: не заявлено користувачем → не всі критерії виконано, тому default single-agent (один implementer на трек, задачі в порядку хвиль). Перемкнути можна через `/run-plan ... mode:multi` (хвилі нижче вже без конфліктів володіння).
Arch plan review: required — змінюються контракти (`*/src/vendor/shared/**`), новий шлях запису у security-critical `server/src/platform/contained-read.ts`, фіча охоплює 2 пакети (server, client).

## Goal
Додати на сторінку Project Context перемикач `Preview | Edit`, plain-text редактор і збереження існуючого виявленого `.md` документа у робоче дерево клону через новий `PUT /repos/:id/context/file` з перевіркою версії (`content_hash` / `expected_hash`), атомарним contained-записом і per-path lock. Після збереження кеші клієнта оновлюються (список, токени, "Used by", обидві Context-вкладки), а нові рев'ю читають збережений текст.

## Non-goals
- Усе з `Non-goals` спеки (створення/видалення/перейменування документів, commit/push, редагування з Context-вкладок або trace, MCP-інструмент, файли > 64 KiB / не UTF-8, "Overwrite anyway", перехоплення навігації app-shell, збереження CRLF/BOM, rich editor, LLM-редагування, зміни discovery/attachments/snapshot, бейдж "modified locally").
- Без DB-міграцій, нових таблиць чи колонок.
- `reviewer-core/`: без змін. `mcp/`: без змін, лише `typecheck` для перевірки адитивного контракту.
- Поза скоупом за брифом: Resync не оновлює список контексту; docs-адаптер імпортує `DOC_DIRS`/`EXCLUDED_DIRS` з констант модуля (legacy-порушення onion, не чіпаємо); живий ручний прогін з реальним провайдером — справа користувача.

## Requirements review
- **R1 (конфлікт спеки з locked F002 тестами)** — спека §Dependencies 2: "`DocumentSource.readText` success result gains `hash`". Locked F002 тести перевіряють точну форму результату через `toEqual`: `server/test/contained-read-text.test.ts:30` (`readContainedText` → `{ ok: true, text }`) і `server/test/project-context-discovery.test.ts:81-82` (`FsDocumentSource.readText` → `{ ok: true, text }`). Додаткове поле `hash` зламає обидва. Жоден AC не вимагає саме `readText` (AC-21 — про відповідь роуту). Рішення D1 (потрібне підтвердження користувача): `readText`/`readContainedText` лишаються байт-у-байт як є, хеш дає НОВИЙ метод порту `readTextVersioned` (без relock). Альтернатива — дослівно за спекою + relock 2 файлів лише з явного дозволу користувача (`lock_tests.py --relock --by-user`).
- **R2** — Verification AC-1…AC-20 вказує `client ProjectContextView.test.tsx`; цей файл locked (F002, `~/.claude/plans/project-context/runs/20261208-174515-8c3c/locked-tests.json`). Нові тести йдуть у НОВИЙ `ProjectContextView.edit.test.tsx`; locked файл не редагується. Протиріч між AC-1…AC-20 і locked F002 тестом не знайдено (тест не обгортає `ToastProvider` — див. R6; Refresh без чернетки не питає підтвердження — AC-16 сумісний з F002/AC-6).
- **R3** — AC-26 "contains `..`": підрядок чи сегмент шляху? Припущення: повторно використовується `validateAttachPath` (`server/src/modules/project-context/helpers.ts:32-37`, сегмент `..`), як у GET; фікстури Verification (`docs/../x.md`) проходять обидва варіанти.
- **R4** — спека не визначає результат, коли повторне читання ПІД lock (AC-24) не вдається. Припущення: `not_found` → 404 `context_doc_not_found` (як EC-4); `too_large`/`unreadable` → 409 `context_doc_conflict` (файл змінився після завантаження).
- **R5** — порядок AC-28…AC-30, коли застосовні кілька: перевіряємо у порядку AC-28 → AC-29 → AC-30 (як у §Dependencies).
- **R6** — `useToast()` кидає без `ToastProvider` (`client/src/lib/toast.tsx:24-27`), а locked F002 тест рендерить `ProjectContextView` без нього. Тому тости фічі йдуть через модульний `notify` (`client/src/lib/toast.tsx:34-39`), який без провайдера є no-op (D2).
- **R7** — коди, яких немає у AC-14 (413 від `bodyLimit` 1 MiB, 409 `repo_not_cloned`, 422 `validation_error`): fallback `context.editor.saveError.generic`, один тост (AC-14 fallback). 422 явно в AC-14 — generic.
- **R8** — AC-27 на рівні роуту практично недосяжний: discovery пропускає symlink-и (`Dirent.isFile()`, `fs-document-source.ts:22`) → спершу 404 (AC-40). Тому AC-27 доводиться unit-тестом contained write (як у Verification), а сервіс мапить `invalid_path` адаптера на 400 `invalid_context_path`.
- **R9 (insight vs code)** — `client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it" (update 2026-12-08) згадує `stripRawHtml` у `ProjectContextView/helpers.ts`; у коді його немає, сторінка використовує `<Markdown skipHtml>` (`ProjectContextView.tsx:104`). Код важливіший: AC-18 рендерить чернетку тим самим `<Markdown skipHtml>`.

## Decisions
| # | Topic | Options | Recommended | Trade-offs & risks | Source |
|---|---|---|---|---|---|
| D1 | Звідки `content_hash` | A: новий метод порту `readTextVersioned` + `readContainedTextHashed`, `readText` без змін · B: `readText` отримує `hash` (дослівно спека) + relock 2 locked тестів | **A** (потрібне підтвердження користувача) | A: без relock, F002 lock цілий; відхилення лише від формулювання §Dependencies, не від AC. B: відповідає тексту спеки, але вимагає relock користувачем | R1; `server/test/contained-read-text.test.ts:30`; `server/test/project-context-discovery.test.ts:81-82` |
| D2 | Тости save | `useToast()` · `notify` з `@/lib/toast` | **`notify`** | `useToast` зламає всі locked F002 тести (немає провайдера); `notify` у тестах без провайдера no-op, тому новий edit-тест обгортає `ToastProvider` | `client/src/lib/toast.tsx:24-39` |
| D3 | Де contained write | у `server/src/platform/contained-read.ts` · новий `contained-write.ts` | **`contained-read.ts`** | Файл уже у `scripts/agent/security-critical.json` → повний security-рев'ю автоматично; спільні containment-хелпери. Мінус: назва файлу "read" | `scripts/agent/security-critical.json:6` |
| D4 | Plain-text editor | розширити `Textarea` з `@devdigest/ui` адитивними optional props · сирий `<textarea>` у фічі | **розширити `Textarea`** | Конвенція "UI only from `@devdigest/ui`"; потрібні `ariaLabel`, `autoFocus`, `onKeyDown`; обов'язкове оновлення `/showcase` | `client/AGENTS.md` (Conventions, Gotchas); `client/src/vendor/ui/kit/Textarea.tsx:4-38` |
| D5 | Lock AC-25 | private Map у сервісі · окремий `KeyedLock` у модулі | **`KeyedLock` (NEW `server/src/modules/project-context/keyed-lock.ts`), створюється як `private readonly lock = new KeyedLock()` у `ProjectContextService` (чисто in-memory, без нової обов'язкової dep; наявні тести будують сервіс з `{repo,tokens,docs}`)** | Тестується unit-тестом окремо; сервіс — singleton контейнера (`server/src/platform/container.ts:163-170`), тож lock спільний для запитів одного процесу (NFR-9) | spec AC-25, NFR-9 |
| D6 | Стан редактора і скидання при зміні документа | `key={selected}` на піддереві · хук у View + явний reset в обробниках вибору/Refresh | **хук у View + reset в обробниках** | Підтвердження (AC-16) потрібне ДО зміни вибору, тому `dirty` має бути у View; reset в event handler, не в effect (frontend-architecture §10) | frontend-architecture §10 |
| D7 | Підтвердження "Reload latest" | новий ключ · повторно `context.editor.discardConfirm` | **`discardConfirm`** | Менше ключів; той самий сенс (відкинути чернетку) | AC-15, AC-16 |

## Global constraints
- Contracts: two byte-identical copies (`server/src/vendor/shared`, `client/src/vendor/shared`), `scripts/check-contracts.sh`; changed only in Wave 0. `index.ts` обох копій уже має `export * from './contracts/project-context.js'` (`server/src/vendor/shared/index.ts:24`) — новий експорт підхоплюється без правки `index.ts`.
- Commands run from inside the package dir (pnpm: server, client; npm: reviewer-core, mcp); через `scripts/agent/with-env.sh`.
- Без DB-міграцій; `server/src/db/**` не чіпаємо.
- Робоче дерево вже містить незакомічені зміни F002 у файлах контрактів, `keys.ts`, `context.json`, `Showcase.tsx`, `container.ts` — план будується поверх поточного стану, нічого з F002 не відкочувати.
- Locked F002 тести (manifest `~/.claude/plans/project-context/runs/20261208-174515-8c3c/locked-tests.json`) — не редагуються і не входять у Files owned: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.test.tsx`, `server/test/contained-read-text.test.ts`, `server/test/project-context-discovery.test.ts`, `server/test/project-context.it.test.ts`, `server/test/project-context-run.it.test.ts`, `server/test/project-context-resolve.test.ts`, `server/test/trace-project-context-contract.test.ts`, обидва `ContextTab.test.tsx`, `ProjectContextBlock.test.tsx`, `TraceBody.test.tsx`, `reviewer-core/test/prompt-project-context.test.ts`. Вони мають лишатися зеленими (`cmd: locked`).
- Повторне використання: `validateAttachPath`, `docType`, `buildExcerpt` (`server/src/modules/project-context/helpers.ts`), `MAX_DOC_BYTES` (`constants.ts:4`), `AppError` (`server/src/platform/errors.ts:7`), `TokenEstimator` (`ports.ts:3`), `api.put` і `ApiError` (`client/src/lib/api.ts`), `queryKeys` (`client/src/lib/hooks/keys.ts`), `Button`/`Markdown`/`Textarea` з `@devdigest/ui`, `notify` з `@/lib/toast`.
- Помилки: семантичні 400/404/409/500 — `new AppError(code, fixedMessage, status)` (`server/INSIGHTS.md` › "Use a bare AppError for 400; ValidationError is 422"); глобальний handler віддає `err.message` для не-`AppError` (`server/src/app.ts:173-176`), тому сервіс ОБОВ'ЯЗКОВО ловить усі fs-помилки запису й кидає `AppError('context_doc_write_failed', 'Could not save the document', 500)`.
- Логи й тексти помилок: ніколи не містять тексту документа чи абсолютного шляху клону (AC-33, AC-34, NFR-6).

## Interfaces
- `SpecFile.content_hash` — existing `server/src/vendor/shared/contracts/platform.ts:252-262` + client copy — NEW поле `z.string().regex(/^[0-9a-f]{64}$/).nullish()` — T1; consumed T3 (GET/PUT), T4/T6 (клієнт).
- `SaveContextDocumentInput` / type — NEW у `contracts/project-context.ts` (обидві копії): `{ path: z.string().min(1).max(1024), content: z.string(), expected_hash: z.string().regex(/^[0-9a-f]{64}$/) }`; response — `SpecFile` — T1; consumed T3 (route body), T4.
- `DocVersionedResult = { ok: true; text: string; hash: string } | { ok: false; reason: ProjectContextSkipReason }` — NEW у `server/src/modules/project-context/ports.ts` — T1.
- `DocWriteResult = { ok: true } | { ok: false; reason: 'invalid_path' | 'not_found' | 'write_failed' }` — NEW у `ports.ts` — T1.
- `DocumentSource.readTextVersioned(cloneRoot: string, rel: string, opts: { maxBytes: number }): Promise<DocVersionedResult>` — NEW метод порту — T1 (сигнатура), T2 (реалізація у `FsDocumentSource`), T3 (споживач). `readText` без змін (D1).
- `DocumentSource.writeText(cloneRoot: string, rel: string, bytes: Uint8Array): Promise<DocWriteResult>` — NEW метод порту — T1, T2, T3.
- `SaveLog = { info(obj: Record<string, unknown>, msg: string): void }` — NEW тип у `ports.ts` — T1; T3.
- `readContainedTextHashed(cloneRoot: string, rel: string, opts: { maxBytes: number }): Promise<ContainedHashedResult>` — NEW у `server/src/platform/contained-read.ts`; `ContainedHashedResult = { ok: true; text: string; hash: string } | { ok: false; reason: 'not_found' | 'too_large' | 'unreadable' }` — stub T1, impl T2.
- `writeContainedText(cloneRoot: string, rel: string, bytes: Uint8Array, hooks?: { beforeRename?: () => Promise<void> }): Promise<ContainedWriteResult>`; `ContainedWriteResult = { ok: true } | { ok: false; reason: 'invalid_path' | 'not_found' | 'write_failed' }` — NEW у `contained-read.ts`; `hooks.beforeRename` — тестовий seam для AC-23 ("target swapped for a symlink before rename"); fs-функції імпортуються іменовано з `node:fs/promises`, щоб тест міг `vi.mock` `rename` — stub T1, impl T2.
- `ProjectContextService.saveDocument(ws: string, repoId: string, input: SaveContextDocumentInput, log: SaveLog): Promise<SpecFile>` — NEW — stub T1, impl T3.
- `KeyedLock` — NEW `server/src/modules/project-context/keyed-lock.ts`: `class KeyedLock { run<T>(key: string, fn: () => Promise<T>): Promise<T> }` — T3 (не потрібен stub: locked тести його не імпортують).
- `PUT /repos/:id/context/file` — NEW у `server/src/modules/project-context/routes.ts`: `schema: { params: IdParams, body: SaveContextDocumentInput, response: { 200: SpecFile } }`, handler: `getContext` → `service().saveDocument(workspaceId, req.params.id, req.body, req.log)` — T1 (повний тонкий handler; сервіс — stub).
- `queryKeys.skillContextAll: () => ["skill-context"] as const` — NEW у `client/src/lib/hooks/keys.ts` — T1; consumed T4.
- `useSaveContextDocument(repoId: string)` → `UseMutationResult<SpecFile, Error, SaveContextDocumentVars>`; `SaveContextDocumentVars = { path: string; content: string; expectedHash: string }` — NEW у `client/src/lib/hooks/context.ts` — stub T1, impl T4, consumed T6.
- `Textarea` NEW optional props `ariaLabel?: string`, `autoFocus?: boolean`, `onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void` — `client/src/vendor/ui/kit/Textarea.tsx` — T5; consumed T7.
- `useDocumentEditor` — NEW `ProjectContextView/useDocumentEditor.ts` — T6; consumed T7 (див. T6).

## Locked acceptance tests
Пише `test-writer` після Wave 0, до реалізації; далі lock (sha256). Назва кожного `it` починається з `AC-n`. Шлях `PCV` = `client/src/app/repos/[repoId]/context/_components/ProjectContextView`.

| Test file (NEW) | Covers (AC ids) | Lane (unit / it / client) | Needs stubs from |
|---|---|---|---|
| `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` | AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-18, AC-19, AC-20 | client | T1 (контракт `content_hash` у фікстурах) |
| `client/src/lib/hooks/context.save.test.tsx` | AC-9, AC-11, AC-14 | client | T1 (`useSaveContextDocument`, `queryKeys.skillContextAll`) |
| `server/test/contained-write.test.ts` | AC-23, AC-27 | unit | T1 (`writeContainedText`) |
| `server/test/project-context-save.service.test.ts` | AC-30, AC-33, AC-34 | unit | T1 (`saveDocument`, `DocumentSource` типи) |
| `server/test/project-context-save.it.test.ts` | AC-21, AC-22, AC-24, AC-25, AC-26, AC-28, AC-29, AC-31, AC-32, AC-35, AC-36, AC-40 | it | T1 (route + stub service) |
| `server/test/project-context-save-run.it.test.ts` | AC-37, AC-38 | it | T1 |
| `server/test/project-context-save-contract.test.ts` | AC-21, AC-22 | unit | T1 (контракти) |
| `server/test/git-sync-reset.test.ts` | AC-39 | unit | — (поведінка вже існує: `server/src/adapters/git/simple-git.ts:213-225`) |

Вказівки для test-writer (щоб не повторити relock-и F002, root `INSIGHTS.md` › "Locked acceptance tests must be checked against the intended implementation and the real environment"):
- Edit-тест: копіювати підхід `startServer`/`renderView` з locked `ProjectContextView.test.tsx` (лише читати), але обгорнути у `ToastProvider` (з `@/lib/toast`) і створювати `QueryClient` з тим самим `MutationCache.onError`, що й `client/src/lib/providers.tsx:43-48` (або рендерити всередині `Providers`), щоб AC-14 "exactly one toast" доводив роль `meta.inlineError`. Фікстура документа з `content_hash` (64 hex). Помилкові відповіді — функціями (`client/INSIGHTS.md` › "A plain-object route in mockFetch cannot fail"). Банер/тост шукати за текстом, не `findByRole("status")` (`client/INSIGHTS.md` › "findByRole("status") returns the empty toast region"). XSS-перевірки AC-5/AC-18 формулювати як "елемент `script`/`a` не створено" (`client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it"). AC-16/AC-15 — `vi.spyOn(window, "confirm")`; AC-15 — мок `navigator.clipboard.writeText`; AC-17 — spy на `window.addEventListener`/`removeEventListener` з `"beforeunload"`.
- AC-23 rename-failure: `vi.mock("node:fs/promises", …)` з частковим моком `rename`; symlink-swap — через `hooks.beforeRename`. Режим `0640` перевіряти `stat().mode & 0o777`.
- it-тести: підхід `appWith()`/`makeClone` з locked `server/test/project-context.it.test.ts:43-70` (лише читати); AC-36 — лічильники `MockLLMProvider`/`MockEmbedder` з `server/src/adapters/mocks.ts`; AC-37/AC-38 — патерн run-тесту з locked `server/test/project-context-run.it.test.ts`.
- `pnpm lint` на нових client-тестах до lock (без `as any`).

## Waves (single-agent: виконувати в цьому порядку)
| Wave | Tasks | Depends on |
|---|---|---|
| 0 | T1 | — |
| — | RED: test-writer → `red_check.py` → `lock_tests.py lock` | T1 |
| 1 | T2, T4, T5 | T1 |
| 2 | T3, T6 | T2 (T3), T4 (T6) |
| 3 | T7 | T5, T6 |

## Tasks

### T1 — Wave 0: контракти, порт, stubs, роут, ключ кешу
- **Track:** backend · **Wave:** 0 · **Depends on:** —
- **Goal:** Адитивні контракти в обох копіях, нові типи порту, stubs для всіх символів, які імпортують locked тести, тонкий PUT-роут і префікс-ключ `skill-context`.
- **Covers:** AC-21, AC-22 (контрактна частина); NFR-7
- **Files owned:** modify: `server/src/vendor/shared/contracts/platform.ts`, `client/src/vendor/shared/contracts/platform.ts`, `server/src/vendor/shared/contracts/project-context.ts`, `client/src/vendor/shared/contracts/project-context.ts`, `server/src/modules/project-context/ports.ts`, `server/src/platform/contained-read.ts`, `server/src/adapters/docs/fs-document-source.ts`, `server/src/modules/project-context/service.ts`, `server/src/modules/project-context/routes.ts`, `client/src/lib/hooks/keys.ts`, `client/src/lib/hooks/context.ts`
- **Read-only context:** `server/src/vendor/shared/index.ts:23-24`, `server/src/modules/project-context/routes.ts:36-43`, `client/src/lib/hooks/context.ts:1-35`, `scripts/check-contracts.sh`
- **Steps:**
  1. `SpecFile`: додати `content_hash` (64 lowercase hex, `.nullish()`) поруч із `content`, коментар "single-document routes only" — ідентично в обох копіях `platform.ts`.
  2. `project-context.ts` (обидві копії): `SaveContextDocumentInput` + `export type` за Interfaces; `path` — те саме правило, що `ContextFileQuery.path`. `index.ts` не змінювати (`export *`).
  3. `ports.ts`: додати `DocVersionedResult`, `DocWriteResult`, `SaveLog`, методи `readTextVersioned`, `writeText` у `DocumentSource`; `readText`/`DocReadResult` не змінювати.
  4. `contained-read.ts`: експортувати `ContainedHashedResult`, `ContainedWriteResult`, stubs `readContainedTextHashed`, `writeContainedText` з тілом `throw new Error('NOT_IMPLEMENTED')`. `readContainedText` не змінювати.
  5. `FsDocumentSource`: методи `readTextVersioned` → `readContainedTextHashed`, `writeText` → `writeContainedText` (делегування).
  6. `ProjectContextService.saveDocument` stub (`throw new Error('NOT_IMPLEMENTED')`).
  7. `routes.ts`: PUT `/repos/:id/context/file` за Interfaces; оновити doc-коментар зі списком роутів.
  8. `keys.ts`: `skillContextAll` з коментарем-префіксом (як `agentContextAll`). `context.ts`: stub `useSaveContextDocument` + `SaveContextDocumentVars` (тіло `throw new Error('NOT_IMPLEMENTED')`).
- **Insights to read:** `server/INSIGHTS.md` › "Read the zod skill as Zod 3, not v4" — `z.string().regex(...)`, без v4 API; root `INSIGHTS.md` › "Do not change a contract's semantics only to silence a non-critical tooling warning" — `nullish` для `content_hash`, не змінювати семантику наявних полів.
- **Skills:** `zod`, `onion-architecture`
- **Risk:** high — контракт у двох копіях і security-critical файл `contained-read.ts`.
- **Acceptance:**
  - [T1.A1] cmd: contracts
  - [T1.A2] cmd: typecheck server
  - [T1.A3] cmd: typecheck client
  - [T1.A4] cmd: typecheck mcp
  - [T1.A5] grep: `content_hash` in `*/src/vendor/shared/contracts/platform.ts` expect =2
  - [T1.A6] grep: `export const SaveContextDocumentInput` in `*/src/vendor/shared/contracts/project-context.ts` expect =2
  - [T1.A7] grep: `'/repos/:id/context/file'` in `server/src/modules/project-context/routes.ts` expect =2
  - [T1.A8] grep: `skillContextAll` in `client/src/lib/hooks/keys.ts` expect =1
  - [T1.A9] test: `server/test/project-context-save-contract.test.ts` :: "AC-21"
  - [T1.A10] test: `server/test/project-context-save-contract.test.ts` :: "AC-22"
  - [T1.A11] cmd: locked
- **Verify (local, targeted):** `pnpm typecheck` у server і client; `npm run typecheck` у mcp; `scripts/check-contracts.sh`.

### T2 — Contained hashed read і contained atomic write
- **Track:** backend · **Wave:** 1 · **Depends on:** T1
- **Goal:** Реалізувати `readContainedTextHashed` і `writeContainedText` (strict realpath, exclusive temp, mode, lstat re-check, rename, cleanup).
- **Covers:** AC-21, AC-23, AC-27, AC-33
- **Files owned:** modify: `server/src/platform/contained-read.ts` · unit tests (free): `server/test/contained-read-hashed.test.ts` (NEW)
- **Read-only context:** `server/src/platform/contained-read.ts:14-79`, `server/src/adapters/docs/fs-document-source.ts:44-47`
- **Steps:**
  1. Unit-тест першим (free файл): хеш = SHA-256 тих самих байтів, що декодовані; `too_large`/`unreadable`/`not_found` без `hash`.
  2. `readContainedTextHashed`: та сама послідовність, що `readContainedText` (containment → `stat` → size → `readFile` як Buffer → fatal UTF-8 decode), плюс `createHash('sha256').update(bytes).digest('hex')` над ТИМ САМИМ буфером. Спільну частину винести у private-функцію, але зовнішній результат `readContainedText` лишається рівно `{ ok: true, text }` (locked `contained-read-text.test.ts`).
  3. `writeContainedText`: (a) `realRoot = realpath(cloneRoot)`; `expected = resolve(realRoot, rel)`; `realpath(expected)` (ENOENT → `not_found`); `!==` expected → `invalid_path`; відкинути `rel` порожній/абсолютний/NUL/з сегментом `..`; явно перевірити containment: `expected === realRoot + sep + …`, тобто `expected.startsWith(realRoot + sep)` (або перевикористати `resolveContainedPath`, `contained-read.ts:14-27`), інакше `invalid_path`. (b) `lstat(expected)` — не regular file → `invalid_path`; `mode = st.mode & 0o7777`. (c) temp у `dirname(expected)`: ім'я `.devdigest-save-<randomBytes(8) hex>.tmp` (ніколи не `.md`), `open(tmp, 'wx', mode)`, потім `realpath(dirname(tmp))` має дорівнювати `dirname(expected)` (захист від підміни каталогу-предка на symlink між перевіркою й створенням temp), інакше `unlink(tmp)` і `invalid_path`; `fh.chmod(mode)` (обійти umask), записати `bytes`, `close`; без `fsync`. (d) `await hooks?.beforeRename?.()`. (e) `lstat(expected)` знову: не regular file → cleanup + `invalid_path`. (f) `rename(tmp, expected)`. (g) будь-яка помилка після створення temp → `unlink(tmp)` best-effort і `write_failed` (або `invalid_path` для кроку e); помилки open/write → `write_failed`. Функція НІКОЛИ не кидає і не повертає `err.message`.
  4. Імпортувати `open`, `rename`, `unlink`, `lstat`, `realpath` іменовано з `node:fs/promises` (тестовий `vi.mock`).
- **Insights to read:** —
- **Skills:** `security`, `onion-architecture`
- **Risk:** high — security-critical шлях (`scripts/agent/security-critical.json:6`), запис на диск поза БД, symlink/TOCTOU.
- **Acceptance:**
  - [T2.A1] cmd: typecheck server
  - [T2.A2] test: `server/test/contained-write.test.ts` :: "AC-23"
  - [T2.A3] test: `server/test/contained-write.test.ts` :: "AC-27"
  - [T2.A4] grep: `NOT_IMPLEMENTED` in `server/src/platform/contained-read.ts` expect 0
  - [T2.A5] semantic: temp-файл створюється з `'wx'` у каталозі цілі, ім'я не закінчується на `.md`, mode цілі зберігається, після успіху чи будь-якої помилки temp не лишається, а realpath-рівність перевіряється до запису (risk: high)
  - [T2.A6] cmd: locked
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/contained-write.test.ts test/contained-read-hashed.test.ts test/contained-read-text.test.ts`.

### T3 — Save use case, `content_hash` у GET, lock, лог
- **Track:** backend · **Wave:** 2 · **Depends on:** T2
- **Goal:** `saveDocument` у порядку §Dependencies, `content_hash` у `getDocument`, `KeyedLock`, один лог-рядок, фіксоване 500-повідомлення.
- **Covers:** AC-21, AC-22, AC-24, AC-25, AC-26, AC-28, AC-29, AC-30, AC-31, AC-32, AC-33, AC-34, AC-35, AC-36, AC-37, AC-38, AC-39, AC-40; NFR-2, NFR-6
- **Files owned:** create: `server/src/modules/project-context/keyed-lock.ts` · modify: `server/src/modules/project-context/service.ts`, `server/src/modules/project-context/helpers.ts`, `server/src/modules/project-context/constants.ts` · unit tests (free): `server/test/keyed-lock.test.ts` (NEW), `server/test/project-context-save-helpers.test.ts` (NEW)
- **Read-only context:** `server/src/modules/project-context/service.ts:30-76,208-214,252-256`, `server/src/platform/errors.ts:7-23`, `server/src/app.ts:130-178`, `server/src/modules/reviews/routes.ts:41` (патерн `req.log`)
- **Steps:**
  1. Unit-тести першими: `KeyedLock` (серіалізація одного ключа, паралельність різних, звільнення після reject); helper `hasLoneSurrogate`.
  2. `keyed-lock.ts`: in-process `Map<string, Promise<unknown>>` ланцюжок, видалення ключа після завершення, release у `finally`.
  3. `helpers.ts`: `hasLoneSurrogate(text: string): boolean` (regex на непарні `\uD800-\uDBFF` / `\uDC00-\uDFFF`; `String.prototype.isWellFormed` не типізований при `lib: ES2022`, `server/tsconfig.json:20`). Хеш у сервісі НЕ рахується: його завжди дає адаптер (`readTextVersioned`), зокрема для щойно записаних байтів (крок 6.7), тож сервіс не імпортує `node:crypto`/`node:fs`.
  4. `constants.ts`: `SAVE_WRITE_FAILED_MESSAGE = 'Could not save the document'` (data only).
  5. `getDocument`: замінити `readText` на `readTextVersioned`, у відповідь додати `content_hash: read.hash`; у гілках `content: null` — `content_hash: null`. `listDocuments`, `readAll`, `buildList`, `resolveForRun` — без змін (вони на `readText`).
  6. `saveDocument(ws, repoId, input, log)`: (1) `validateAttachPath(input.path)` інакше 400 `invalid_context_path` (AC-26); (2) `requireRepo` → 404 (AC-31); (3) `!clonePath` або `discover` = null → існуючий `notCloned()` (AC-32); (4) шлях не в `discover` → 404 `context_doc_not_found` (AC-40); (5) `bytes = Buffer.from(input.content, 'utf8')`; `> MAX_DOC_BYTES` → 400 `context_doc_too_large` (AC-28); поточний розмір з discovery `> MAX_DOC_BYTES` або `readTextVersioned` = `too_large`/`unreadable` → 400 `context_doc_not_editable` (AC-29); `hasLoneSurrogate` → 400 `invalid_context_content` (AC-30); (6) `lock.run(`${repoId}:${path}`)`: `readTextVersioned` знову — `not_found` → 404 `context_doc_not_found`, інші `!ok` або `hash !== expected_hash` → 409 `context_doc_conflict` (AC-24, R4); `writeText` — `invalid_path` → 400 `invalid_context_path` (AC-27), `not_found` → 404 `context_doc_not_found`, `write_failed` або будь-який throw → 500 `context_doc_write_failed` з `SAVE_WRITE_FAILED_MESSAGE` (AC-33); (7) перерахунок ВСЕРЕДИНІ `lock.run`: `readTextVersioned` записаного файлу (дає `hash` тих самих байтів) або, якщо читання не вдалося, — 500 `context_doc_write_failed`; повернути `SpecFile` `{ path, type: docType, size: bytes.length, tokens: tokens.count(text), too_large: false, excerpt: buildExcerpt(text), content: text, content_hash: hash }` (AC-22); (8) весь `saveDocument` обгорнутий так, що будь-який не-`AppError` (зокрема з `tokens.count`, `buildExcerpt`) перетворюється на `new AppError('context_doc_write_failed', SAVE_WRITE_FAILED_MESSAGE, 500)` і ніколи не доходить до глобального handler (`app.ts:173-176`); `try/finally`: рівно один `log.info({ repoId, path, bytes: bytes.length, outcome }, 'project-context save')`, `outcome` = `'saved'` або `AppError.code` (для не-AppError — `context_doc_write_failed`); без тексту, без `clonePath`, без `log.child` (AC-34).
  7. Жодних викликів репозиторію на запис, LLM, embedder, jobs (AC-35, AC-36). AC-37/AC-38/AC-39 — без нового коду: run читає файл через `resolveForRun`, snapshot уже в БД, `sync()` уже робить `reset --hard`; доводиться locked тестами.
- **Insights to read:** `server/INSIGHTS.md` › "Use a bare AppError for 400; ValidationError is 422" — 400/409/500 через `new AppError(code, msg, status)`.
- **Skills:** `onion-architecture`, `security`
- **Risk:** high — authz (workspace scope), запис у робоче дерево, конкурентність, витік шляху в помилках/логах.
- **Acceptance:**
  - [T3.A1] cmd: typecheck server
  - [T3.A2] test: `server/test/project-context-save.it.test.ts` :: "AC-21"
  - [T3.A3] test: `server/test/project-context-save.it.test.ts` :: "AC-22"
  - [T3.A4] test: `server/test/project-context-save.it.test.ts` :: "AC-24"
  - [T3.A5] test: `server/test/project-context-save.it.test.ts` :: "AC-25"
  - [T3.A6] test: `server/test/project-context-save.it.test.ts` :: "AC-26"
  - [T3.A7] test: `server/test/project-context-save.it.test.ts` :: "AC-28"
  - [T3.A8] test: `server/test/project-context-save.it.test.ts` :: "AC-29"
  - [T3.A9] test: `server/test/project-context-save.service.test.ts` :: "AC-30"
  - [T3.A10] test: `server/test/project-context-save.it.test.ts` :: "AC-31"
  - [T3.A11] test: `server/test/project-context-save.it.test.ts` :: "AC-32"
  - [T3.A12] test: `server/test/project-context-save.service.test.ts` :: "AC-33"
  - [T3.A13] test: `server/test/project-context-save.service.test.ts` :: "AC-34"
  - [T3.A14] test: `server/test/project-context-save.it.test.ts` :: "AC-35"
  - [T3.A15] test: `server/test/project-context-save.it.test.ts` :: "AC-36"
  - [T3.A16] test: `server/test/project-context-save-run.it.test.ts` :: "AC-37"
  - [T3.A17] test: `server/test/project-context-save-run.it.test.ts` :: "AC-38"
  - [T3.A18] test: `server/test/git-sync-reset.test.ts` :: "AC-39"
  - [T3.A19] test: `server/test/project-context-save.it.test.ts` :: "AC-40"
  - [T3.A20] grep: `NOT_IMPLEMENTED` in `server/src/modules/project-context/service.ts` expect 0
  - [T3.A21] grep: `drizzle-orm|node:` in `server/src/modules/project-context/service.ts` expect 0
  - [T3.A22] semantic: навіть throw із абсолютним шляхом у `err.message` (з будь-якого кроку сервісу) дає лише фіксоване 500-повідомлення; жодна відповідь з помилкою і жоден лог-рядок save не містять абсолютного шляху клону чи тексту документа; 500 завжди з фіксованим повідомленням (risk: high)
  - [T3.A23] cmd: integration server
  - [T3.A24] cmd: locked
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run test/keyed-lock.test.ts test/project-context-save-helpers.test.ts test/project-context-save.service.test.ts`; `pnpm exec vitest run test/project-context-save.it.test.ts test/project-context-save-run.it.test.ts` (Docker).

### T4 — Клієнтський save-хук з оновленням кешів
- **Track:** ui · **Wave:** 1 · **Depends on:** T1
- **Goal:** `useSaveContextDocument` з `meta: { inlineError: true }` і кеш-оновленнями AC-11.
- **Covers:** AC-9, AC-11, AC-14
- **Files owned:** modify: `client/src/lib/hooks/context.ts`
- **Read-only context:** `client/src/lib/hooks/context.ts:78-107`, `client/src/lib/hooks/keys.ts:20-39`, `client/src/lib/hooks/skills.ts:45-62` (патерн `meta`)
- **Steps:**
  1. `mutationFn`: `api.put<SpecFile>(`${repoPath(repoId)}/context/file`, { path, content, expected_hash: expectedHash })`.
  2. `meta: { inlineError: true }`; без `retry` на рівні хука (`client/INSIGHTS.md` › "Per-query retry overrides on hooks").
  3. `onSuccess(doc, vars)`: `qc.setQueryData(queryKeys.contextDoc(repoId, vars.path), doc)`; `invalidateQueries` для `queryKeys.context(repoId)`, `queryKeys.contextUsage(repoId, vars.path)`, `queryKeys.agentContextAll()`, `queryKeys.skillContextAll()`.
  4. Без тостів у хуку (тости — у T6).
- **Insights to read:** `client/INSIGHTS.md` › "Don't toast mutation errors in components" (update про `meta: { inlineError: true }`).
- **Skills:** `frontend-architecture`
- **Risk:** normal — кеш-інваріанти; немає security-критичного шляху.
- **Acceptance:**
  - [T4.A1] cmd: typecheck client
  - [T4.A2] test: `client/src/lib/hooks/context.save.test.tsx` :: "AC-11"
  - [T4.A3] test: `client/src/lib/hooks/context.save.test.tsx` :: "AC-9"
  - [T4.A4] test: `client/src/lib/hooks/context.save.test.tsx` :: "AC-14"
  - [T4.A5] grep: `inlineError: true` in `client/src/lib/hooks/context.ts` expect =1
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/lib/hooks/context.save.test.tsx src/lib/hooks/context.test.ts`.

### T5 — `Textarea` з `@devdigest/ui`: accessible name, autofocus, keydown
- **Track:** ui · **Wave:** 1 · **Depends on:** T1
- **Goal:** Адитивні optional props для редактора і їх показ у `/showcase`.
- **Covers:** AC-3, AC-5, AC-19, AC-20
- **Files owned:** modify: `client/src/vendor/ui/kit/Textarea.tsx`, `client/src/components/showcase/Showcase.tsx`
- **Read-only context:** `client/src/vendor/ui/kit/Textarea.tsx:1-38`, `client/src/components/showcase/Showcase.tsx:165-175`, `client/src/vendor/ui/README.md`
- **Steps:**
  1. Додати `ariaLabel` → `aria-label`, `autoFocus`, `onKeyDown`; існуючі виклики без змін; лише CSS-змінні.
  2. У Showcase додати приклад з `ariaLabel` (gotcha `client/AGENTS.md`).
- **Insights to read:** —
- **Skills:** `frontend-architecture`
- **Risk:** low — адитивні props спільного компонента.
- **Acceptance:**
  - [T5.A1] cmd: typecheck client
  - [T5.A2] grep: `ariaLabel` in `client/src/vendor/ui/kit/Textarea.tsx` expect >=1
  - [T5.A3] grep: `ariaLabel` in `client/src/components/showcase/Showcase.tsx` expect >=1
  - [T5.A5] cmd: unit client
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run src/components/showcase`.

### T6 — Хелпери і хук стану редактора
- **Track:** ui · **Wave:** 2 · **Depends on:** T4
- **Goal:** Уся логіка Edit (чернетка, dirty, guard-и, save/cancel/conflict, beforeunload, Ctrl/Cmd+S) у хуку й чистих функціях.
- **Covers:** AC-7, AC-8, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-20
- **Files owned:** create: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/constants.ts` · modify: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/helpers.ts` · unit tests (free): `client/src/app/repos/[repoId]/context/_components/ProjectContextView/helpers.test.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.test.tsx` (NEW)
- **Read-only context:** `client/src/lib/toast.tsx:24-39`, `client/src/lib/api.ts:8-17`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx:17-33`
- **Steps:**
  1. Unit-тести першими (helpers.test.ts — не locked, розширити).
  2. `constants.ts`: `MAX_DOC_BYTES = 65536`, `SAVE_ERROR_CODES` (6 кодів AC-14, `as const`), `CONFLICT_CODE = "context_doc_conflict"`.
  3. `helpers.ts`: `normalizeEol(text)` (`\r\n`, `\r` → `\n`), `utf8ByteLength(text)` (`new TextEncoder().encode(text).length`), `toKiB(bytes)`, `saveErrorKey(err: unknown)` → `editor.saveError.<code>` або `editor.saveError.generic`, `isSaveShortcut(e)` (`key` `s`/`S` з `ctrlKey || metaKey`, без `altKey`).
  4. `useDocumentEditor({ repoId, doc, refetch })` (doc = `SpecFile | undefined`, `isDocReady`): стан `{ mode: "preview" | "edit", draft: string | null, conflict: boolean }` (один `useReducer`/`useState` об'єкт). Похідне: `loadedText = normalizeEol(doc.content)`, `isDirty`, `bytes`, `isTooLarge`, `canEdit` (content і content_hash не null та doc готовий), `canSave` (dirty && !tooLarge && !mutation.isPending). Дії: `enterEdit`, `enterPreview` (чернетку зберігає, AC-18), `change`, `save` (guard `canSave`; `mutate({ path, content: draft, expectedHash })`; onSuccess → reset, mode preview, `notify.success(t("editor.saved"))`; onError → 409 `context_doc_conflict` → `conflict = true`, без тосту; інакше `notify.error(t(saveErrorKey(err)))` — рівно один), `cancel`, `reloadLatest` (`window.confirm(t("editor.discardConfirm"))` → reset + `refetch` документа; `refetch` — параметр хука з `useContextDoc` у View, без прямого fetch), `copyDraft` (`navigator.clipboard?.writeText(draft)`), `confirmDiscard()` (true якщо не dirty або підтвердив), `reset()`, `handleEditorKeyDown(e)` (`isSaveShortcut` → `preventDefault` + `save`).
  5. Один `useEffect`: `beforeunload` listener лише поки `isDirty` (cleanup знімає).
  6. `notify` замість `useToast` (D2, R6).
- **Insights to read:** `client/INSIGHTS.md` › "Awaiting mutateAsync in a click handler without catch" — використовувати `mutate` з колбеками або `try/catch`; `client/INSIGHTS.md` › "Don't toast mutation errors in components" — тут тост помилки свідомо локальний, бо `meta.inlineError` вимикає глобальний.
- **Skills:** `frontend-architecture`, `next-best-practices`
- **Risk:** normal — втрата чернетки/дублі тостів; не security-critical.
- **Acceptance:**
  - [T6.A1] cmd: typecheck client
  - [T6.A4] grep: `useToast` in `client/src/app/repos/[repoId]/context/_components/ProjectContextView/**/*.ts*` expect 0
  - [T6.A5] grep: `beforeunload` in `client/src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.ts` expect >=1
  - [T6.A6] grep: `addEventListener\("keydown"` in `client/src/app/repos/[repoId]/context/_components/ProjectContextView/**/*.ts*` expect 0
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm exec vitest run "src/app/repos/[repoId]/context/_components/ProjectContextView/helpers.test.ts" "src/app/repos/[repoId]/context/_components/ProjectContextView/useDocumentEditor.test.tsx"`.

### T7 — UI: перемикач, редактор, notice, банер конфлікту, guard-и, i18n
- **Track:** ui · **Wave:** 3 · **Depends on:** T5, T6
- **Goal:** Підключити `useDocumentEditor` до `ProjectContextView` і відрендерити всі стани Edit за AC-1…AC-20.
- **Covers:** AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-18, AC-19, AC-20; NFR-4, NFR-5, NFR-8
- **Files owned:** create: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/ModeToggle/ModeToggle.tsx`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/ModeToggle/index.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/DocumentEditor.tsx`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/index.ts`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/styles.ts` · modify: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.tsx`, `client/src/app/repos/[repoId]/context/_components/ProjectContextView/styles.ts`, `client/messages/en/context.json` · unit tests (free): `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/ModeToggle/ModeToggle.test.tsx` (NEW), `client/src/app/repos/[repoId]/context/_components/ProjectContextView/_components/DocumentEditor/DocumentEditor.test.tsx` (NEW)
- **Read-only context:** `client/src/app/repos/[repoId]/pulls/[number]/_components/DiffTab/_components/OrderToggle/OrderToggle.tsx` (патерн `role="group"` + `aria-pressed`), `client/src/vendor/ui/primitives/Button.tsx:10-82` (`...rest` → `aria-*`), `client/src/lib/repo-context.tsx` (`activeRepo.full_name`)
- **Steps:**
  1. `context.json`: `mode.preview` → "Preview", `mode.edit` → "Edit"; NEW `mode.label`, `editor.label` ("Edit {path}"), `editor.notEditable`, `editor.localOnlyNotice` (текст AC-6 з `{repo}`), `editor.unsaved`, `editor.cancel`, `editor.saved`, `editor.tooLarge` (з `{kib}`), `editor.conflict`, `editor.reloadLatest` ("Reload latest"), `editor.copyMyText` ("Copy my text"), `editor.discardConfirm`, `editor.saveError.{invalid_context_path,context_doc_not_found,context_doc_too_large,context_doc_not_editable,invalid_context_content,context_doc_write_failed,generic}`. Існуючі `editor.save|saving|loadError` не змінювати.
  2. `ModeToggle`: `role="group"` з `aria-label` `mode.label`, два `Button` з `@devdigest/ui` з `aria-pressed`; Edit `disabled` коли `!canEdit`, з `aria-describedby` на видимий текст `editor.notEditable` лише при `content`/`content_hash` = null (AC-4).
  3. `DocumentEditor`: notice AC-6 (повне ім'я з `useActiveRepo`), `Textarea` (`ariaLabel` = `editor.label` з path, `autoFocus`, `onKeyDown` = `handleEditorKeyDown`, `mono`), розмір `editor.tooLarge` при перевищенні, `Save` (label `editor.saving` під час запиту, `disabled={!canSave}`), `Cancel`, банер `editor.conflict` з двома кнопками. Plain text only — без `Markdown` у Edit (AC-5, NFR-8).
  4. `ProjectContextView`: заголовок документа = path + `ModeToggle` + маркер `editor.unsaved` при dirty; Preview рендерить `<Markdown skipHtml>{draft ?? loadedText}</Markdown>` (AC-18); вибір у дереві: `if (!editor.confirmDiscard()) return; editor.reset(); setSelected(path)` (AC-2, AC-16); `handleRefresh` спершу `confirmDiscard` + `reset` (AC-16), далі наявна логіка (locked F002/AC-6 лишається зеленим). Помилки `doc.isError`/loading — Edit вимкнений (AC-4).
  5. Фокус після Save/Cancel — на видимій кнопці Edit (NFR-4).
- **Insights to read:** `client/INSIGHTS.md` › "A view toggle must show the order actually rendered, not the stored preference" — `aria-pressed` відповідає реально показаному режиму (Edit недоступний → Preview pressed); `client/INSIGHTS.md` › "Status colour tokens are --ok / --warn / --crit" — банер конфлікту `--warn`/`--warn-bg`; `client/INSIGHTS.md` › "vendor/ui Markdown drops raw HTML instead of escaping it" — див. R9.
- **Skills:** `frontend-architecture`, `next-best-practices`
- **Risk:** normal — UI-поведінка; locked F002 тест сторінки має лишитися зеленим.
- **Acceptance:**
  - [T7.A1] cmd: typecheck client
  - [T7.A2] cmd: lint client
  - [T7.A24] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-3"
  - [T7.A25] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-13"
  - [T7.A26] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-17"
  - [T7.A3] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-1"
  - [T7.A4] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-2"
  - [T7.A5] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-4"
  - [T7.A6] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-5"
  - [T7.A7] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-6"
  - [T7.A8] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-7"
  - [T7.A9] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-8"
  - [T7.A10] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-9"
  - [T7.A11] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-10"
  - [T7.A12] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-12"
  - [T7.A13] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-14"
  - [T7.A14] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-15"
  - [T7.A15] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-16"
  - [T7.A16] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-18"
  - [T7.A17] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-19"
  - [T7.A18] test: `client/src/app/repos/[repoId]/context/_components/ProjectContextView/ProjectContextView.edit.test.tsx` :: "AC-20"
  - [T7.A19] grep: `"preview": "Preview"` in `client/messages/en/context.json` expect =1
  - [T7.A20] grep: `localOnlyNotice` in `client/messages/en/context.json` expect =1
  - [T7.A21] grep: `<textarea` in `client/src/app/**/*.tsx` expect 0
  - [T7.A22] cmd: locked
  - [T7.A23] cmd: unit client
- **Verify (local, targeted):** `pnpm typecheck`; `pnpm lint`; `pnpm exec vitest run "src/app/repos/[repoId]/context"`.

## Risks
- Locked F002 тести ламаються від зміни форми `readText`/`readContainedText` — D1 (новий метод), `cmd: locked` у T1/T2/T3/T7.
- `useToast` без провайдера валить locked тест сторінки — D2 (`notify`), grep T6.A4.
- TOCTOU / symlink-swap між перевіркою і rename — realpath-рівність + повторний `lstat` + temp у тому ж каталозі; залишковий ризик після пом'якшення (перевірка `realpath(dirname(tmp))` у T2; заміна каталогу-предка між цією перевіркою і `rename` — `rename` не слідує symlink-цілі, тож запис у чужий файл неможливий) прийнятний для local-first (спека AC-23), позначити для architecture-reviewer.
- umask обрізає mode temp-файлу — явний `fh.chmod(mode)`.
- Витік абсолютного шляху через глобальний handler (`server/src/app.ts:173-176`) — сервіс ловить усі помилки запису й кидає фіксоване `AppError` (T3.A22).
- Lock лише в межах процесу — NFR-9, задокументовано.
- Подвійний тост помилки — `meta.inlineError` + один локальний `notify.error`; доводиться edit-тестом з реальним `MutationCache`.

## Follow-ups
- e2e flow (agent-browser): відкрити документ → Edit → Save → Preview показує текст (через main session / `e2e/`).
- Docs через `doc-writer`: `server/README.md` §API map (новий PUT), `client/README.md` (Edit mode), примітка про local-only edit.
- Main session (рішення потрібне, F9): розглянути додавання `server/src/adapters/docs/**` до `scripts/agent/security-critical.json` (адаптер тепер пише на диск).
- Main session: оновити `client/INSIGHTS.md` (R9: `stripRawHtml` більше не існує, сторінка на `<Markdown skipHtml>`).

## Proposed extras (not planned)
- Спільний `skipHtml`-за-замовчуванням для `Markdown`, щоб не залежати від пропа на кожній сторінці.
- Бейдж "modified locally" (вже deferred у спеці).

## Open questions / assumptions
- D1 (relock чи новий метод порту) — default assumed: новий метод `readTextVersioned`, без relock; потрібне підтвердження користувача.
- R3 `..` — default assumed: сегментне правило `validateAttachPath`.
- R4 результат невдалого повторного читання під lock — default assumed: 404 для `not_found`, інакше 409 `context_doc_conflict`.
- R5 порядок AC-28 → AC-29 → AC-30.
- R7 інші коди/статуси на клієнті — `editor.saveError.generic`.
- D7 "Reload latest" використовує `context.editor.discardConfirm`.
