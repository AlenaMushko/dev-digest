# Незалежний імплементаційний рев'ю: DevDigest — L06 Product Eval Pipeline (T1–T14)

Дата: 2026-12-13 · Рев'юер: Claude (основна сесія, без субагентів) · Базова лінія: коміт `511b793` (wave 0) + незакомічені зміни T3–T14 (53 файли, ~3000 доданих рядків).
Джерело істини: `specs/eval-pipeline/spec.md`, `plan.md`, locked-тести, 6 скріншотів.
Код, тести, spec, plan, lock-метадані **не змінювались**. LLM-виклики та Docker-інтеграція **не запускались**.

Чого не перевірено (межі рев'ю): `.it.test.ts` (потрібен Docker) не запускались; усе, що позначено «підтверджено читанням коду», не відтворювалось запуском, крім окремо вказаного (H-1 відтворено мінімальним скриптом на `p-queue`). Клієнтську частину переглянуто в обсязі EvalCaseModal, EvalsTab, hooks, FindingCard/FindingsPanel, дашбордів; візуальної звірки з пікселями не робилось.

---

## 1. Executive summary

- **Якість:** висока для обсягу. Скорер, хешування/snapshot, компаратор/алерт, міграція з guard-ом і partial unique index зроблені чисто, шари дотримані (domain без IO, порти в споживача, Drizzle лише в репозиторії).
- **Відповідність spec:** практично повна; відхилення — AC-48 (сповіщення про редакцію після Save), AC-41 (error-стани), AC-17 (snapshot не в одній транзакції), AC-30 (7 з 11 обмежень — допустимо як «короткий текст»).
- **Locked-тести:** 20 файлів цілі (`lock_tests.py verify` → OK). Єдиний змінений locked-файл `RecentRunsTable.test.tsx` має запис релоку в маніфесті з причиною «user-approved» — **це не порушення**; нова версія суворіша за потреби (per-row asserts), а не слабша.
- **Tolerant parsing `findings`:** валідацію **не послаблено**. Толерантність лише на читанні (`repository.ts:52`), контракт відповіді `EvalRunResult.findings: z.array(Finding)` лишився строгим, шлях запису (executor → `saveResult`) типізований. Недолік — мовчазне відкидання без логу/лічильника (L-1).
- **Готовність до T15:** **ще ні.** Два High-дефекти варто виправити до платного прогону: H-1 (падіння процесу при збої БД посеред запуску) і H-2 (DoS через необмежені діапазони); плюс M-2 (скрипт sensitivity може перезаписати вже записаний evidence-звіт).
- **Знахідки:** Critical 0 · High 2 · Medium 7 · Low 7.

---

## 2. Review assessment

| Area | Status | Що зроблено добре | Проблеми та причини | Рекомендація |
|---|---|---|---|---|
| Specification compliance | PARTIAL | AC-1…AC-51 мають реалізацію; non-goals (Promote / Run all agents / Run on save) не реалізовані в UI | AC-48 notice після Save (M-1); AC-41 error-стани (M-6); AC-17 не в одній транзакції (M-5); три grep-перевірки плану формально падають на коментарях (L-4) | Закрити M-1, M-6; L-4 — прибрати слова з коментарів |
| Evaluation correctness | PASS | `scoring.ts`: forbidden-хіти виключаються до Kuhn-матчингу, кожен finding рівно в одному TP/FP, `null` для нульових знаменників, стійкий tie-break (overlap↓, start↑, end↑, index) | Лише дрібниця: `expect` за замовчуванням трактується як `must_find` у скорері та валідаторі узгоджено — ок | Без змін |
| Snapshot & reproducibility | PASS (з застереженням) | `freezeRun`: `structuredClone`, сортування по id, канонічний JSON, `dataset_hash` без id кейсів, `config_hash` включає тіла skills; executor читає лише snapshot, повторна редакція перед моделлю | Читання кейсів/агента/skills — окремі запити, не одна транзакція (M-5); формат skill-блоку продубльовано в executor (L-5) | M-5 — зчитувати в одній REPEATABLE READ транзакції або повторно звіряти `agent.version`; L-5 — спільний helper |
| Architecture | PASS | routes тонкі; service → порти; `domain/*` без IO; composition root у `wiring.ts`; без імпорту чужих модулів | `service.ts` приймає `reads` опційним (`throw new Error('read model not configured')`) — тестова зручність у production-коді | Необов'язково: зробити `reads` обов'язковим |
| Database | PARTIAL | Guard у міграції першим, до будь-якого DROP/ALTER; partial unique index `eval_runs_one_active_per_agent_uq`; cascade run→results, set null для `source_finding_id`; scalar-only summary-запити без join до results (AC-51) | Немає індексу на `eval_run_results(case_id)` (M-3); немає UNIQUE `(run_id, case_id)`; `eval_cases.owner_id` без FK → осиротілі кейси після видалення агента (M-7) | Додати індекс і unique окремою новою міграцією |
| Security | PARTIAL | Усі запити з `workspace_id`; redact двічі (при збереженні й перед моделлю), інваріант кількості рядків перевіряється; `safeError` маскує й обрізає помилки провайдера; логи без вмісту кейсів | `source_finding_id` не валідується (M-4); `notes` і вкладені значення `input_meta` не редагуються (L-6); необмежені діапазони → CPU/пам'ять (H-2) | Виправити H-2, M-4 |
| Reliability | PARTIAL | Атомарний claim `queued→running`; 409 через unique index без read-then-insert; reaper при старті; повне/часткове виконання з `errored_cases` | Необроблений rejection при збої `saveResult` (H-1); немає run-level watchdog (M-8); TOCTOU ліміту 100 кейсів (L-7) | Виправити H-1; розглянути watchdog |
| Frontend | PARTIAL | Hooks лише через `lib/hooks`; i18n; polling 2 с зупиняється на terminal і на unmount; 409 → прикріплення до активного запуску; Promote/Run-on-save/Run-all-agents відсутні | Немає error-станів для runs/метрик/старту/видалення (M-6); notice про редакцію після Save не показується (M-1); приховану підказку disabled-кнопки бачать лише скрінрідери (L-3) | Закрити M-1, M-6 |
| Testing | PARTIAL | Поведінкові тести з fake-портами, concurrency лічильником, виконання без Docker; `verify:l06` — явний список файлів; lock цілий | Тест `executor-internal` «no unhandled rejection» має один кейс і не відтворює дефект (H-1); `.it.` не запускались у цьому рев'ю | Додати тест на 2+ кейси зі збоєм `saveResult` у одного |
| Sensitivity pipeline (лише код) | PARTIAL | Ізоляція (`--confirm-isolated`, не production, лише local host); мутує тільки агентів з префіксом `eval-sensitivity-`; cleanup тільки stale+idle+in-progress; `finally` відновлює промпт; агент і runs зберігаються для скріншота | Перезапис звіту (M-2); частковий результат платних варіантів втрачається при збої; немає SIGINT/SIGTERM handler (план T14 step 1); poll без таймауту | Виправити M-2 до T15 |
| Performance | PASS | Список/дашборд — скалярні колонки; `cases_done` — корельований підзапит лише для активних; `limit ≤ 50` | `listWithLastResult` без індексу по `case_id` (M-3); дашборд all-agents — по запиту на агента (прийнятно при малій кількості агентів) | M-3 |

---

## 3. Actionable findings

Позначки: **[C]** — підтверджено (читанням коду; H-1 — додатково запуском), **[R]** — потенційний ризик.

| ID | Severity | File:line | AC/EC | Problem | Why it matters | Recommended fix |
|---|---|---|---|---|---|---|
| H-1 [C] | High | `server/src/modules/eval/executor.ts:146-157` | AC-18, AC-20, EC-10/11 | `tasks.push(queue.add(...))` — проміси задач не мають обробника, доки не завершиться `await queue.onIdle()`. Якщо `repo.saveResult` кидає, поки інші кейси ще виконуються, Node генерує `unhandledRejection` (відтворено скриптом на `p-queue`: «UNHANDLED db down», потім «PromiseRejectionHandledWarning»). У `server/src` немає `process.on('unhandledRejection')`, тож за замовчуванням процес падає. try/catch у `wiring.ts` цього не ловить, бо відхилення відбувається поза `await`. Тест `eval-executor-internal.test.ts:26` має один кейс — рейс не виникає. | Тимчасовий збій БД посеред запуску може обвалити весь API; запуск залишається `running` до наступного boot-reaper; користувач втрачає і інші запити. | Обгорнути тіло задачі в try/catch (зберегти першу помилку у змінну, продовжити/скасувати чергу), або `Promise.allSettled(tasks)` без `onIdle`; додати тест з 2+ кейсами, де один `saveResult` кидає, а інший ще працює. |
| H-2 [C] | High | `server/src/modules/eval/domain/case-validation.ts:35,44`; `server/src/vendor/shared/contracts/eval-ci.ts:32` | AC-5, AC-6 | (a) `intersects()` ітерує `for n = start..end` по діапазону очікування; `end_line` — `z.number().int().min(1)` без верхньої межі, тож `end_line: 9e15` блокує event loop. (b) `hunkLines()` для hunk без рядків додає `newStart..newStart+newLines` у `Set`; `newLines` береться з заголовка `@@ … +1,999999999 @@` без обмеження → пам'ять/CPU. Валідація йде до збереження, тобто досяжна одним POST. | Один запит (навіть у local-first сценарії, або з зараженого diff/PR) вішає або валить API. Ліміт розміру diff (200 KB) цього не стримує. | Замінити цикл на перевірку перетину інтервалів (hunk-діапазони замість множини рядків) і/або обмежити `end_line` (напр. ≤ 1 000 000) і `newLines`; додати тест з гігантським діапазоном. Контракт змінювати в обох `vendor/shared` копіях. |
| M-1 [C] | Medium | `client/src/components/eval/EvalCaseModal/EvalCaseModal.tsx:106-111` | AC-48, EC-23 | Нотис про редакцію показується лише з `draft.redactions`. Відповідь Save (`EvalCaseSaved.redactions`) ігнорується, модалка одразу `onClose()`. Секрет, вставлений вручну, мовчки маскується. | Користувач не знає, що збережений кейс відрізняється від введеного; спека вимагає сповіщення для «draft і save». | Показувати нотис із `r.redactions` перед закриттям (або лишати модалку відкритою зі станом «збережено, замасковано N»). |
| M-2 [C] | Medium | `server/scripts/eval-sensitivity.ts:214` (також `:123`) | AC-44, AC-45, T14/T15 | `writeFileSync(REPORT_PATH, md)` безумовно перезаписує `specs/eval-pipeline/sensitivity-report.md`. Повторний успішний запуск знищує вже записаний acceptance-evidence. Результати платних варіантів, що вже завершились, губляться, якщо наступний варіант кидає. `poll` (`for(;;)`) без таймауту. SIGINT/SIGTERM handler з плану T14 відсутній. | Втрата платного evidence; зависання скрипта на завислому run. | Писати звіт у файл з timestamp або відмовляти без `--force`; записувати часткові рядки після кожного варіанта; додати ліміт очікування й signal handlers. |
| M-3 [C] | Medium | `server/src/db/schema/eval.ts:120`; `repository.ts` `listWithLastResult` | AC-36, AC-51 | Індекс лише на `eval_run_results(run_id)`. `listWithLastResult` фільтрує `case_id IN (…)` + join до runs → скан усієї таблиці результатів, яка росте на `кейсів × запусків`. Немає UNIQUE `(run_id, case_id)` — повторний `saveResult` дасть дубль. | Evals-tab (опитується кожні 2 с під час запуску) сповільнюється зі зростанням історії. | Нова міграція: `index(case_id, run_id)` та unique `(run_id, case_id)`. Застосовані міграції не редагувати. |
| M-4 [C] | Medium | `service.ts:92,103-110`; `repository.ts` `insert` | AC-2, AC-15 | `source_finding_id` приймається від клієнта без перевірки. Невідомий id → FK-порушення (23503) → 500 замість 4xx. Чужий workspace: `assertStaleConfirmed` отримує `ctx = null` і мовчки пропускає перевірку, FK цей id приймає → кейс прив'язується до чужого finding. | Некоректна відповідь API; слабка ізоляція workspace (на single-user local — низький практичний ризик). | У `createCase`/`updateCase`: якщо `source_finding_id` заданий і `getFindingContext(ws, id)` = null → 404/422. |
| M-5 [R] | Medium | `service.ts:157-205` | AC-17, EC-8/9 | Кейси, агент і skills читаються окремими запитами, `insertRun` — окремий запит; «в одній транзакції» (AC-17) не виконано. | Теоретично `agent_version` і `config_hash` можуть описувати різні стани, якщо агента змінили між читаннями; на практиці вікно мілісекунди. | Читати в одній транзакції або повторно перевірити `agent.version` після `loadPromptSkills` і повторити. |
| M-6 [C] | Medium | `EvalsTab.tsx:59-148`; `RecentRunsTable`, `EvalMetricCards` | AC-41, AC-36 | Помилки `runs`, `dashboard`, `start`, `del` не показуються; `runs.data ?? []` не відрізняє loading/error від порожнього. Невдалий старт (422 `no_eval_cases`, 500) — тиша. Помилка/`failed` запуску з модалки без результату — тиша. | AC-41 вимагає loading/empty/error/populated для кожного нового компонента; користувач не бачить причини, чому «нічого не сталося». | Показати `ErrorState`/inline alert для `runs`, `start.error`, `del.error`; у модалці — статус `failed` + `run.error`. |
| M-7 [C] | Medium | `server/src/modules/agents/repository.ts:131` (`deleteById`); `db/schema/eval.ts:25` | AC-42 (суміжне) | `eval_cases.owner_id` без FK; видалення агента не видаляє його кейси (runs каскадуються, cases — ні). | Осиротілі дані (редагований diff) назавжди; кейси лишаються в БД без власника. | У `deleteById` видаляти кейси в тій самій транзакції, або виконати окрему очистку; sensitivity-скрипт робить це вручну, що підтверджує прогалину. |
| M-8 [R] | Medium | `executor.ts:127-196` | AC-22, EC-10/11 | Немає run-level timeout/watchdog; зависле звернення до провайдера тримає `running` і, через unique index, блокує нові запуски агента до рестарту. | Агент «залипає»; reaper лише при старті. | Таймаут на кейс/запуск (AbortSignal) або періодичний reaper за `started_at`. |
| L-1 [C] | Low | `repository.ts:52-69` | AC-31 | `parseFindings/parseDropped` мовчки відкидають елементи, що не парсяться; `got` у БД не збігається з довжиною `findings` у відповіді, без логу. | Приховує пошкодження даних. Не послаблює валідацію запису. | Логувати (`warn`, лише лічильник) і/або віддавати `got` від довжини розпарсеного; тест залишити. |
| L-2 [C] | Low | `service.ts` `createCase` | AC-6 | Ліміт 100 кейсів: read-then-insert (TOCTOU). | Два паралельні POST можуть перевищити ліміт. | Незначно; за потреби — перевірка в транзакції або `count` у INSERT. |
| L-3 [C] | Low | `FindingCard.tsx:132` | AC-8 | Підказка disabled-кнопки — візуально прихований `span` (1×1 px); бачать лише скрінрідери. Спека: «disabled with a hint». | Видимий користувач не розуміє, чому кнопка неактивна. | `title`/tooltip або видимий текст. |
| L-4 [C] | Low | `CompareRunsModal.tsx:124`, `EvalCaseModal.tsx:65`, `EvalDashboardView.tsx:59` | T11.A4, T12.A4, T13.A2 | Коментарі містять «Promote», «Run on save», «Run all agents» — grep-приймання плану з «expect 0» формально падають. | Скрипти приймання дадуть хибний FAIL. | Переформулювати коментарі. |
| L-5 [C] | Low | `executor.ts:37` vs `reviews/helpers.ts:107` | AC-17/18 | Формат skill-блоку `### name\nbody` продубльовано. | Зміна форматування в production-рев'ю тихо розсинхронізує eval і реальний запуск. | Спільний helper або тест-паритет. |
| L-6 [C] | Low | `redact-case.ts`, `EvalCaseModal.tsx` | AC-48 | `notes` та нестрокові/вкладені значення `input_meta` (passthrough) не редагуються й не мають ліміту розміру; редагування існуючого кейсу в модалці перезаписує `input_meta` лише `{pr_title, pr_body}`. | Побічні поля тихо губляться; секрет у вкладеному полі збережеться. Модель ці поля не отримує. | Обмежити схему `input_meta` двома рядками або редагувати рекурсивно. |
| L-7 [C] | Low | `contracts/eval-ci.ts:206` (`case_id: z.string()`) | AC-16 | Не-UUID `case_id` доходить до Postgres → помилка приведення типу → 500. | Некоректний код відповіді. | `z.string().uuid()` у обох копіях контракту. |

---

## 4. Recommended actions

**MUST FIX before T15**
1. H-1 — безпечне завершення пулу задач у executor + тест на 2+ кейси.
2. H-2 — позбутися ітерації по діапазонах і обмежити `end_line` / `newLines` (контракт у двох копіях, `check-contracts.sh`).
3. M-2 — захистити `sensitivity-report.md` від перезапису, зберігати частковий результат, таймаут очікування (інакше платний прогін T15 ризикує evidence).

**SHOULD FIX**
4. M-1 (notice після Save), M-6 (error-стани), M-4 (валідація `source_finding_id`), M-3 (індекси, нова міграція), M-7 (каскад кейсів при видаленні агента).
5. M-5 (узгоджене читання snapshot) і M-8 (watchdog) — якщо вистачає ресурсу; для local-first ризик низький.

**OPTIONAL**
6. L-1…L-7 (логування відкинутих findings, ліміт кейсів у транзакції, видима підказка, формулювання коментарів, спільний helper skill-блоку, схема `input_meta`, `uuid` для `case_id`).

---

## 5. Final verdict

**CHANGES REQUIRED** (вузький обсяг).

Основна логіка — скорер, snapshot/хешування, порівняння, міграція, ізоляція sensitivity-скрипта — коректна та відповідає spec; locked-тести цілі, tolerant-parsing не послабив валідацію. Але два High-дефекти (необроблений rejection, що може обвалити процес, і необмежені діапазони, що можуть повісити API) та ризик перезапису evidence-звіту мають бути закриті до платного T15. Решта — Medium/Low і не блокує.

Чекаю вашого рішення; нічого не змінював і не комітив.

---

## 6. Resolution status (2026-12-13, after the approved targeted fixes)

Scope approved by the user: H-1, H-2, M-2, M-1, M-4 mandatory; M-3 only if consistent with the data model; M-6, M-7 only confirmed spec violations; L-1 safe logging; M-5, M-8 and other Low deferred. Locked tests untouched (`lock_tests.py verify` → 20 files intact); new regressions live in new files.

| ID | Status | What was done / why deferred | Regression test |
|---|---|---|---|
| H-1 | FIXED | Task bodies catch persistence errors, first error kept, remaining cases skipped, run failed after `onIdle` (`executor.ts`) | `eval-executor-internal.test.ts` (5 concurrent cases, one `saveResult` throws, no `unhandledRejection`) |
| H-2 | FIXED | Hunk coverage as merged intervals + interval-overlap check; `end_line` and hunk `newLines` are never iterated (`case-validation.ts`) | `eval-validation-internal.test.ts` (extreme `end_line`, huge `newLines`, gap coverage) |
| M-2 | FIXED | `runSensitivity` refuses to run when the report exists unless `--force` (before anything is created or paid for); the partial file `sensitivity-report.partial.md` is rewritten after EACH finished variant (survives a kill, not only `finally`); SIGINT/SIGTERM abort the wait via `AbortSignal` (the run and its agent are left untouched, the original prompt is restored in `finally`); poll deadline 30 min; throw-away agent and runs are kept until `--cleanup`; isolation guard unchanged | `eval-sensitivity-internal.test.ts` (force guard, incremental partial, interruption) |
| M-1 | FIXED | `EvalCaseModal` reads `redactions` from the Save response; when > 0 it stays open with the masked notice, Save disabled, footer button becomes "Close" | `EvalCaseModal.review-fixes.test.tsx` |
| M-4 | FIXED | `assertSourceFinding` on create and on a changed link at update: unknown or foreign-workspace id → 404, no FK 500, no cross-workspace link | `eval-source-finding-internal.test.ts` (6 tests: unknown, foreign workspace, `confirm_stale` bypass, update re-point, unchanged link) |
| M-6 | FIXED (confirmed AC-41 gap) | Evals tab: error states for runs history, metrics, failed start and failed delete; case modal shows a failed single-case run with its error | `EvalsTab.errors.test.tsx`, `EvalCaseModal.review-fixes.test.tsx` |
| L-1 | FIXED | Repository logs `warn` with `{runId, caseId, lost}` counts only when stored findings/dropped entries no longer parse; no content logged | `eval-review-fixes.test.ts` (`unparsedCount`) |
| M-3 | DEFERRED (migration 0019 removed) | Not needed for correctness: each case is executed once per run (single executor path, one active run per agent). The unique index + case index were dropped together with `0019_overrated_swordsman.sql`, its journal entry and `meta/0019_snapshot.json`; 0018 and the schema are back to HEAD. Locked `eval-db.it` untouched | `eval-db.it` 10/10 |
| M-7 | DEFERRED | Spec (AC-42) only requires deleting a case without affecting runs; cascading cases on agent delete is not a stated requirement | — |
| M-5, M-8, L-2…L-7 | DEFERRED | Not confirmed spec violations (M-5 and M-8 are risks for a local-first tool) | — |

**Migration decision:** 0019 reverted (see M-3). If a DB-level one-result-per-case guarantee is wanted later, add it with a relocked `eval-db.it` helper.

**Accepted deviations:** the redundant test files `EvalCaseModal.saved-redactions.test.tsx` and the M-4 block of `eval-review-fixes.test.ts` were removed (covered by `EvalCaseModal.review-fixes.test.tsx` and `eval-source-finding-internal.test.ts`).

**Final verification:** `verify:l06` 174/174; server unit 1244/1245 (only `eval-sensitivity-report.test.ts`, deferred T15 evidence); `eval-db.it` + `eval-routes.it` 17/17 (Docker); client eval+agents 101/101; typecheck server/client OK; contracts identical; locked tests 20/20 intact. **Remaining blockers: none.**
