import type {
  ChatMessage,
  OnboardingCoverage,
  OnboardingErrorCode,
  OnboardingTour,
  StructuredResult,
} from '@devdigest/shared';
import { toJsonSchema } from '../../platform/structured.js';
import { ConfigError } from '../../platform/errors.js';
import { TimeoutError, withTimeout } from '../../platform/resilience.js';
import {
  HANDLER_GUARD_MS,
  LLM_MAX_TOKENS,
  LLM_TIMEOUT_MS,
  MAX_WORKSPACE_PACKAGES,
  MIN_LLM_WINDOW_MS,
} from './constants.js';
import { ONBOARDING_SCHEMA_NAME, OnboardingLlmOutput } from './llm-schema.js';
import { collectManifests, extraManifestDirs } from './manifests.js';
import type {
  Clock,
  CostEstimator,
  HeadReader,
  ManifestReader,
  ModelResolver,
  OnboardingStore,
  RepoIntelReader,
  RunLogger,
  TokenCounter,
} from './ports.js';
import type {
  Excerpt,
  Facts,
  FinishInput,
  ManifestFile,
  RedactionCounts,
  ScoredFile,
  ShedCounts,
} from './types.js';
import { detectComponents } from './domain/components.js';
import { buildDiagram, pickSystemDiagram } from './domain/diagram.js';
import { buildFacts } from './domain/facts.js';
import { groundOutput } from './domain/grounding.js';
import { classifyLlmError } from './domain/lifecycle.js';
import { buildOnboardingRequest } from './domain/prompt.js';
import { buildReadingSet, buildCriticalSet, rankFiles, selectWorkspaceDirs } from './domain/ranking.js';
import { addCounts, redactText } from './domain/redact.js';
import { buildRunSteps } from './domain/run-steps.js';
import { buildTour } from './domain/tour.js';

/** Low temperature: the model only adds short prose to a fixed skeleton. */
const ONBOARDING_TEMPERATURE = 0.2;
const MAX_TOP_DIRS = 20;

export interface GenerationRunnerDeps {
  store: Pick<OnboardingStore, 'getRepoForJob' | 'markRunning' | 'finish'>;
  intel: RepoIntelReader;
  manifests: ManifestReader;
  head: HeadReader;
  model: ModelResolver;
  tokens: TokenCounter;
  cost: CostEstimator;
  log: RunLogger;
  clock: Clock;
  /** Raw text of `onboarding.system.md`; passed to the request builder as is. */
  loadSystemPrompt: () => Promise<string>;
}

type LlmFailureCode = Exclude<OnboardingErrorCode, 'no_facts' | 'interrupted' | 'enqueue_failed' | 'internal_error'>;

const EMPTY_SHED: ShedCounts = { excerpts: 0, dependencies: 0, endpoints: 0, packages: 0 };

function emptyCoverage(): OnboardingCoverage {
  return {
    index_status: 'none',
    index_reason: null,
    files_indexed: 0,
    index_complete: null,
    index_bounded: null,
    hotness_available: false,
    llm: 'failed',
    ecosystem: 'other',
    index_sha: null,
    head_sha: null,
    head_matches_index: false,
    snapshot: 'consistent',
    manifests_read: [],
    manifests_skipped: [],
    packages_included: 0,
    packages_total: 0,
    shed: { ...EMPTY_SHED },
    redactions: { input: {}, output: {} },
    dropped: { paths: 0, tasks: 0, statements: 0, commands: 0, comments: 0, explanations: 0 },
  };
}

/** Top-level dirs of ranked files by descending summed score (fact ids `dir:<name>`). */
function topDirsOf(ranked: ScoredFile[]): string[] {
  const sums = new Map<string, number>();
  for (const f of ranked) {
    const i = f.path.indexOf('/');
    if (i > 0) sums.set(f.path.slice(0, i), (sums.get(f.path.slice(0, i)) ?? 0) + f.score);
  }
  return [...sums.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_TOP_DIRS)
    .map(([d]) => d);
}

/** Ranked files a manifest points at: `main`, `bin`, script targets (exact path tokens, S11). */
function manifestNamedPaths(manifests: ManifestFile[], facts: Facts, ranked: ScoredFile[]): string[] {
  const known = new Set(ranked.map((f) => f.path));
  const tokens: string[] = [];
  const addToken = (t: unknown) => {
    if (typeof t === 'string') tokens.push(t.replace(/^\.\//, ''));
  };
  for (const v of Object.values(facts.scripts)) for (const t of v.split(/\s+/)) addToken(t);
  const root = manifests.find((m) => m.path === 'package.json');
  if (root) {
    try {
      const pkg = JSON.parse(redactText(root.text).text) as Record<string, unknown>;
      addToken(pkg.main);
      if (typeof pkg.bin === 'string') addToken(pkg.bin);
      else if (pkg.bin && typeof pkg.bin === 'object') for (const b of Object.values(pkg.bin)) addToken(b);
    } catch {
      /* malformed package.json: no named files */
    }
  }
  return [...new Set(tokens.filter((t) => known.has(t)))];
}

/** S4: workspace package.json by package score, then README, Dockerfile, version files, compose, Makefile, configs, root package.json last. */
function excerptsOf(manifests: ManifestFile[], facts: Facts): Excerpt[] {
  const tier = (path: string): number => {
    if (path === 'README.md') return 1000;
    if (path === 'Dockerfile') return 1001;
    if (['.nvmrc', '.node-version', '.tool-versions'].includes(path)) return 1002;
    if (/^(docker-)?compose\.ya?ml$|^docker-compose\.ya?ml$/.test(path)) return 1003;
    if (path === 'Makefile' || path === 'justfile') return 1004;
    if (path === 'package.json') return 1006;
    return 1005;
  };
  const out: Excerpt[] = [];
  for (const m of manifests) {
    if (m.path === '.env.example') continue; // names only (AC-3)
    const slash = m.path.lastIndexOf('/');
    const pkg = slash > 0 ? facts.packages.find((p) => p.dir === m.path.slice(0, slash)) : undefined;
    out.push({ path: m.path, text: redactText(m.text).text, score: pkg ? pkg.score : tier(m.path) });
  }
  return out;
}

/**
 * Runs one onboarding generation end to end (AC-12, AC-24, AC-31, AC-58, AC-65).
 * `run` never throws: any failure becomes a `failed` row with a short code.
 */
export class GenerationRunner {
  constructor(private readonly d: GenerationRunnerDeps) {}

  async run(payload: { repoId: string; generationId: string }): Promise<void> {
    const { repoId, generationId } = payload;
    const started = this.d.clock.now();
    try {
      await this.execute(repoId, generationId, started);
    } catch {
      // Only a fixed code is stored or logged: never the message, the stack or repo text.
      await this.finish(repoId, generationId, started, {
        status: 'failed',
        error: 'internal_error',
        model: null,
        tokensIn: null,
        tokensOut: null,
        coverage: emptyCoverage(),
        llmOk: false,
        tour: null,
      });
    }
  }

  private async execute(repoId: string, generationId: string, started: number): Promise<void> {
    const d = this.d;
    if (!(await d.store.markRunning(repoId, generationId))) return; // superseded (EC-5, EC-33)

    const repo = await d.store.getRepoForJob(repoId);
    if (!repo) throw new Error('repo_missing');
    const ref = { owner: repo.owner, name: repo.name };
    const headStart = await d.head.currentHead(ref).catch(() => null);

    const snap = await d.intel.getOnboardingSnapshot(repoId);
    const indexSha = snap.indexSha && snap.indexSha !== '' ? snap.indexSha : null;
    const ranked = rankFiles(snap.files);

    // Manifests (allowlist + chosen workspace package.json files), read through the port only.
    let pkgSel = { dirs: [] as string[], total: 0 };
    const collected = repo.clonePath
      ? await collectManifests(d.manifests, repo.clonePath, (root) => {
          const globs = buildFacts({ manifests: root, ranked: [], edges: [], endpointFacts: [], topDirs: [] })
            .workspaceGlobs;
          pkgSel = selectWorkspaceDirs(globs, ranked, MAX_WORKSPACE_PACKAGES);
          return [...pkgSel.dirs, ...extraManifestDirs(root, topDirsOf(ranked), pkgSel.dirs)];
        })
      : { read: [] as ManifestFile[], skipped: [] };

    const facts = buildFacts({
      manifests: collected.read,
      ranked,
      edges: snap.edges,
      endpointFacts: snap.facts,
      topDirs: topDirsOf(ranked),
    });
    const { steps, droppedCommands } = buildRunSteps(facts);
    const reading = buildReadingSet(ranked);
    const critical = buildCriticalSet(
      ranked,
      snap.facts.map((f) => f.path),
      manifestNamedPaths(collected.read, facts, ranked),
    );
    // System mode: deterministic components + diagram; the model never touches either (AC-17).
    const system = pickSystemDiagram(detectComponents({ manifests: collected.read, facts, ranked }));
    const diagram = system ? { source: system.source, nodes: [] } : buildDiagram(ranked, snap.edges, new Map());

    // Redaction counts of the input: redact the raw texts again (idempotent for the facts themselves).
    let redactionsInput: RedactionCounts = {};
    for (const m of collected.read) redactionsInput = addCounts(redactionsInput, redactText(m.text).counts);

    const coverageBase = (
      shed: ShedCounts,
      headSha: string | null,
    ): Omit<OnboardingCoverage, 'llm' | 'dropped' | 'redactions'> => ({
      index_status: snap.indexStatus,
      index_reason: snap.flagOn ? snap.indexReason : 'flag_off',
      files_indexed: snap.filesIndexed,
      index_complete: snap.coverage.bounded === null ? null : snap.coverage.bounded === 0,
      index_bounded: snap.coverage.bounded,
      hotness_available: snap.coverage.hotnessAvailable,
      ecosystem: facts.ecosystem,
      index_sha: indexSha,
      head_sha: headSha,
      head_matches_index: headSha !== null && headSha === indexSha,
      snapshot: 'consistent',
      manifests_read: collected.read.map((m) => m.path),
      manifests_skipped: collected.skipped,
      packages_included: pkgSel.dirs.length,
      packages_total: pkgSel.total,
      shed,
    });

    const skeleton = (error: LlmFailureCode, shed: ShedCounts, model: string | null): FinishInput => {
      const { tour, coverage } = buildTour({
        facts, steps, critical, reading, diagram, grounded: null,
        coverageBase: coverageBase(shed, headStart),
        redactionsInput, droppedCommands, droppedPaths: 0, components: system?.components,
      });
      return {
        status: 'failed', error, model, tokensIn: null, tokensOut: null, coverage, llmOk: false,
        tour: { json: tour, indexSha, headSha: headStart },
      };
    };

    // AC-24: nothing to say and nothing indexed: no model call, no tour group.
    if (collected.read.length === 0 && snap.indexStatus !== 'full') {
      await this.finish(repoId, generationId, started, {
        status: 'failed', error: 'no_facts', model: null, tokensIn: null, tokensOut: null,
        coverage: { ...emptyCoverage(), ...coverageBase(EMPTY_SHED, headStart), llm: 'failed' },
        llmOk: false, tour: null,
      });
      return;
    }

    const built = buildOnboardingRequest({
      systemPrompt: await d.loadSystemPrompt(),
      facts,
      excerpts: excerptsOf(collected.read, facts),
      candidates: { critical, reading },
      steps,
      diagramNodes: system ? undefined : diagram?.nodes,
      schemaJson: JSON.stringify(toJsonSchema(OnboardingLlmOutput, ONBOARDING_SCHEMA_NAME)),
      count: (t) => d.tokens.count(t),
    });
    if (!built.ok) {
      await this.finish(repoId, generationId, started, skeleton('input_too_large', built.shed, null));
      return;
    }

    let resolved: Awaited<ReturnType<ModelResolver['resolve']>>;
    try {
      resolved = await d.model.resolve(repo.workspaceId);
    } catch (err) {
      const code = err instanceof ConfigError ? 'no_llm_key' : classifyLlmError(err);
      await this.finish(repoId, generationId, started, skeleton(code, built.shed, null));
      return;
    }

    // D7: the model gets min(90 s, 115 s - elapsed); under 10 s left, no request.
    const window = Math.min(LLM_TIMEOUT_MS, HANDLER_GUARD_MS - (d.clock.now() - started));
    if (window < MIN_LLM_WINDOW_MS) {
      await this.finish(repoId, generationId, started, skeleton('llm_timeout', built.shed, resolved.model));
      return;
    }

    const llmStart = d.clock.now();
    let result: StructuredResult<OnboardingLlmOutput>;
    try {
      const call = (async () =>
        resolved.llm.completeStructured({
          model: resolved.model,
          schema: OnboardingLlmOutput,
          schemaName: ONBOARDING_SCHEMA_NAME,
          messages: built.messages as ChatMessage[],
          temperature: ONBOARDING_TEMPERATURE,
          maxTokens: LLM_MAX_TOKENS,
          timeoutMs: LLM_TIMEOUT_MS,
          maxRetries: 0,
        }))();
      call.catch(() => undefined); // D9: a late rejection after the race must not crash the process
      result = await withTimeout(call, window);
    } catch (err) {
      const code = err instanceof TimeoutError ? 'llm_timeout' : classifyLlmError(err);
      await this.finish(repoId, generationId, started, skeleton(code as LlmFailureCode, built.shed, resolved.model), {
        llmMs: d.clock.now() - llmStart,
      });
      return;
    }
    const llmMs = d.clock.now() - llmStart;

    const grounded = groundOutput(result.data, {
      facts,
      steps,
      critical,
      reading,
      validFiles: new Set(ranked.map((f) => f.path)),
      nodeCount: system ? 0 : (diagram?.nodes.length ?? 0),
    });
    // Model labels reach the diagram only through the sanitising builder (AC-18).
    const finalDiagram = system ? diagram : buildDiagram(ranked, snap.edges, grounded.diagramLabels);

    // AC-58: did the index or HEAD move while the model was thinking?
    const state = await d.intel.getIndexState(repoId);
    const headEnd = await d.head.currentHead(ref).catch(() => null);
    const indexEnd = state.lastIndexedSha === '' ? null : state.lastIndexedSha;
    const changed = indexEnd !== indexSha || headEnd !== headStart;

    const base = coverageBase(built.shed, headStart);
    const { tour, coverage } = buildTour({
      facts, steps, critical, reading, diagram: finalDiagram, grounded,
      coverageBase: changed ? { ...base, snapshot: 'changed' } : base,
      redactionsInput, droppedCommands, droppedPaths: 0, components: system?.components,
    });
    await this.finish(
      repoId,
      generationId,
      started,
      {
        status: 'succeeded', error: null, model: result.model || resolved.model,
        tokensIn: result.tokensIn, tokensOut: result.tokensOut, coverage, llmOk: true,
        tour: { json: tour as OnboardingTour, indexSha, headSha: headStart },
      },
      { llmMs },
    );
  }

  /** Terminal write (CAS) plus one log line; a superseded write stays quiet. Never throws. */
  private async finish(
    repoId: string,
    generationId: string,
    started: number,
    input: FinishInput,
    extra: { llmMs?: number } = {},
  ): Promise<void> {
    const d = this.d;
    try {
      const written = await d.store.finish(repoId, generationId, input);
      if (!written) return;
      const usd =
        input.model !== null && input.tokensIn !== null && input.tokensOut !== null
          ? d.cost.estimate(input.model, input.tokensIn, input.tokensOut)
          : null;
      const cov = input.coverage;
      const sections = input.tour?.json.sections;
      d.log.info(
        {
          repoId,
          generationId,
          status: input.status,
          error: input.error,
          durationMs: d.clock.now() - started,
          llmMs: extra.llmMs ?? null,
          tokensIn: input.tokensIn,
          tokensOut: input.tokensOut,
          usd,
          manifestsRead: cov.manifests_read.length,
          shedExcerpts: cov.shed.excerpts,
          sections: sections ? sections.length : 0,
        },
        'onboarding generation finished',
      );
    } catch {
      try {
        d.log.warn({ repoId, generationId, error: 'internal_error' }, 'onboarding generation write failed');
      } catch {
        /* logging must not throw either */
      }
    }
  }
}
