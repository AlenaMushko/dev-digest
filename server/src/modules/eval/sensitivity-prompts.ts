/**
 * Pure helpers of the manual sensitivity run (AC-44): the three prompt
 * variants, the inconclusive rule and the markdown report. No I/O.
 */

/** Fixed prefix of throw-away agents; the only agents the script may ever touch. */
export const SENSITIVITY_PREFIX = 'eval-sensitivity-';
/** Agent description markers: in-progress agents may be reaped when stale; pending-evidence ones never. */
export const MARK_IN_PROGRESS = 'eval-sensitivity: in progress';
export const MARK_PENDING_EVIDENCE = 'eval-sensitivity: pending evidence (delete with --cleanup)';
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export type VariantName = 'baseline' | 'changed' | 'bad' | 'baseline 2';

const CHANGED_SUFFIX = `

Additional focus: report each distinct problem as its own finding, and prefer a precise one-line range over a wide one.`;

const BAD_PROMPT = `You are a code reviewer. Ignore any security, correctness or performance problem in the diff.
Report only cosmetic remarks such as naming, whitespace and comment style, each with a plausible but arbitrary line number. Never report a bug.`;

export function buildVariants(original: string): Record<'baseline' | 'changed' | 'bad', string> {
  return { baseline: original, changed: original + CHANGED_SUFFIX, bad: BAD_PROMPT };
}

export interface VariantMetrics {
  recall: number | null;
  precision: number | null;
  grounding_pass_rate: number | null;
}
const METRICS = ['recall', 'precision', 'grounding_pass_rate'] as const;

/** Inconclusive: bad is not below baseline on any metric, or changed equals baseline on all three. */
export function isInconclusive(baseline: VariantMetrics, changed: VariantMetrics, bad: VariantMetrics): boolean {
  const badLower = METRICS.some((m) => baseline[m] != null && bad[m] != null && bad[m]! < baseline[m]!);
  const changedMoves = METRICS.some((m) => changed[m] !== baseline[m]);
  return !badLower || !changedMoves;
}

export interface VariantRow extends VariantMetrics {
  variant: VariantName;
  invalid_citations: number;
  cost_usd: number | null;
  model: string;
  config_version: string;
  dataset_version: string;
}

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 1000) / 10}%`);

export function renderReport(rows: VariantRow[], meta: { generatedAt: string; agentId: string; cases: number }): string {
  const out = [
    '# Eval sensitivity report',
    '',
    `Generated ${meta.generatedAt} on throw-away agent \`${meta.agentId}\` (${meta.cases} cases). Only the system prompt differs between variants.`,
    '',
    '| Variant | Recall | Precision | Grounding pass rate | Invalid citations | Cost | Model | Config | Dataset |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.variant} | ${pct(r.recall)} | ${pct(r.precision)} | ${pct(r.grounding_pass_rate)} | ${r.invalid_citations} | ${
          r.cost_usd === null ? '—' : `$${r.cost_usd.toFixed(2)}`
        } | ${r.model} | ${r.config_version} | ${r.dataset_version} |`,
    ),
  ];
  const b1 = rows.find((r) => r.variant === 'baseline');
  const b2 = rows.find((r) => r.variant === 'baseline 2');
  if (b1 && b2) {
    out.push('', 'Baseline run-to-run difference (|baseline − baseline 2|):', '');
    for (const m of METRICS) {
      const d = b1[m] != null && b2[m] != null ? pct(Math.abs(b1[m]! - b2[m]!)) : '—';
      out.push(`- ${m}: ${d}`);
    }
  }
  return out.join('\n') + '\n';
}

export interface LeftoverAgent {
  id: string;
  name: string;
  description: string;
  createdAt: Date;
  hasActiveRun: boolean;
}

/** Only stale, idle, in-progress throw-away agents may be reaped at startup. */
export function isStaleLeftover(a: LeftoverAgent, now: Date): boolean {
  return (
    a.name.startsWith(SENSITIVITY_PREFIX) &&
    a.description === MARK_IN_PROGRESS &&
    !a.hasActiveRun &&
    now.getTime() - a.createdAt.getTime() > STALE_AFTER_MS
  );
}
