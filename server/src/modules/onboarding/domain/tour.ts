import type {
  OnboardingCoverage,
  OnboardingPathItem,
  OnboardingTour,
  OnboardingSectionStatus,
} from '@devdigest/shared';
import type { Candidate, Facts, GroundedOutput, TourInput } from '../types.js';

type Tour = OnboardingTour['sections'];
interface Verdict {
  status: OnboardingSectionStatus;
  reason: string | null;
}

const OK: Verdict = { status: 'ok', reason: null };

/** `flag_off`, else `index_<reason>` (e.g. `index_repo_too_large`), else `index_<status>` (S7, AC-20). */
function indexReason(base: TourInput['coverageBase']): string {
  if (base.index_reason === 'flag_off') return 'flag_off';
  return `index_${base.index_reason ?? base.index_status}`;
}

function pathItems(set: Candidate[], explanations: Map<string, string> | null): OnboardingPathItem[] {
  return set.map((c) => ({ id: c.id, path: c.path, explanation: explanations?.get(c.id) ?? null }));
}

function list(values: string[]): string {
  return values.map((v) => `\`${v}\``).join(', ');
}

/** Deterministic markdown from facts only (AC-22): the architecture fallback body. */
export function factsSummaryMd(facts: Facts): string {
  const lines: string[] = [];
  const name = facts.packageName ? ` \`${facts.packageName}\`` : '';
  lines.push(`Project${name} (${facts.ecosystem === 'js_ts' ? 'JavaScript / TypeScript' : 'other ecosystem'}).`);
  if (facts.ecosystem === 'js_ts') lines.push(`- Package manager: \`${facts.packageManager}\``);
  const engines = Object.entries(facts.engines).map(([k, v]) => `${k} ${v}`);
  if (engines.length) lines.push(`- Engines: ${list(engines)}`);
  if (facts.stack.length) lines.push(`- Stack: ${list(facts.stack)}`);
  if (facts.topDirs.length) lines.push(`- Top-level directories: ${list(facts.topDirs)}`);
  if (facts.packages.length) lines.push(`- Packages: ${list(facts.packages.map((p) => p.name ?? p.dir))}`);
  if (facts.dependencies.length) lines.push(`- Dependencies: ${list(facts.dependencies)}`);
  if (facts.composeServices.length) lines.push(`- Compose services: ${list(facts.composeServices)}`);
  if (facts.makeTargets.length) lines.push(`- Make targets: ${list(facts.makeTargets)}`);
  if (facts.manifestsRead.length) lines.push(`- Manifests read: ${list(facts.manifestsRead)}`);
  return lines.join('\n');
}

function statementsBody(grounded: GroundedOutput): string {
  return grounded.statements.map((s) => `- ${s.text}`).join('\n');
}

const ZERO_DROPPED: GroundedOutput['dropped'] = {
  paths: 0,
  tasks: 0,
  statements: 0,
  commands: 0,
  comments: 0,
  explanations: 0,
};

/** Assembles the five sections and coverage; skeleton when `grounded` is null (AC-19..AC-23, AC-62). */
export function buildTour(input: TourInput): { tour: OnboardingTour; coverage: OnboardingCoverage } {
  const { facts, steps, critical, reading, diagram, grounded, coverageBase } = input;
  const full = coverageBase.index_status === 'full';
  const unavailableRank: Verdict = { status: 'unavailable', reason: indexReason(coverageBase) };
  const rank: Verdict = !full ? unavailableRank : grounded ? OK : { status: 'degraded', reason: 'llm_failed' };

  // Architecture (AC-19, AC-21, AC-22).
  let archVerdict: Verdict;
  let body: string;
  if (!grounded) {
    archVerdict = { status: 'degraded', reason: 'llm_failed' };
    body = factsSummaryMd(facts);
  } else if (grounded.statements.length === 0) {
    archVerdict = { status: 'degraded', reason: 'ungrounded' };
    body = factsSummaryMd(facts);
  } else {
    archVerdict = OK;
    body = statementsBody(grounded);
  }

  // Run locally (AC-62): steps are deterministic facts, so the skeleton keeps `ok`.
  const noRunFacts =
    steps.length === 0 || (facts.ecosystem === 'other' && facts.makeTargets.length === 0 && facts.composeServices.length === 0);
  const runVerdict: Verdict = noRunFacts ? { status: 'unavailable', reason: 'no_run_facts' } : OK;

  // First tasks (AC-20, AC-21, AC-22, S12).
  let tasksVerdict: Verdict;
  if (!full) tasksVerdict = unavailableRank;
  else if (!grounded) tasksVerdict = { status: 'unavailable', reason: 'llm_failed' };
  else if (grounded.tasks.length === 0 && grounded.dropped.tasks > 0) tasksVerdict = { status: 'degraded', reason: 'ungrounded' };
  else tasksVerdict = OK;

  const sections: Tour = [
    {
      kind: 'architecture',
      ...archVerdict,
      body_md: body,
      statements: grounded?.statements ?? [],
      diagram: diagram?.source ?? null,
      ...(input.components !== undefined ? { components: input.components } : {}),
    },
    {
      kind: 'critical_paths',
      ...rank,
      items: full ? pathItems(critical, grounded?.criticalExplanations ?? null) : [],
    },
    {
      kind: 'run_locally',
      ...runVerdict,
      steps: noRunFacts ? [] : steps.map((s) => ({ id: s.id, command: s.command, comment: grounded?.comments.get(s.id) ?? null })),
    },
    {
      kind: 'reading_path',
      ...rank,
      items: full ? pathItems(reading, grounded?.readingExplanations ?? null) : [],
    },
    {
      kind: 'first_tasks',
      ...tasksVerdict,
      items: full && grounded ? grounded.tasks : [],
    },
  ];

  const dropped = grounded?.dropped ?? ZERO_DROPPED;
  const coverage: OnboardingCoverage = {
    ...coverageBase,
    llm: grounded ? 'ok' : 'failed',
    redactions: { input: input.redactionsInput, output: grounded?.redactionsOutput ?? {} },
    dropped: {
      ...dropped,
      paths: dropped.paths + input.droppedPaths,
      commands: dropped.commands + input.droppedCommands,
    },
  };
  return { tour: { sections }, coverage };
}
