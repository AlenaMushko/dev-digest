import type { CiFailOn, CiPostAs } from '@devdigest/shared';
import { CiError } from '../errors.js';
import { providerSecretName } from '../provider.js';
import { sanitizeAgentSlug } from './snapshot.js';

/** Bumped whenever the generated workflow changes shape; first comment line of the file. */
export const WORKFLOW_FORMAT_VERSION = 1;

/** Full commit SHAs of the pinned actions (PV-4, verified with `git ls-remote`). */
export const ACTION_PINS = {
  checkout: { ref: 'actions/checkout', tag: 'v7.0.1', sha: '3d3c42e5aac5ba805825da76410c181273ba90b1' },
  setupNode: { ref: 'actions/setup-node', tag: 'v7.2.0', sha: '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce' },
  uploadArtifact: {
    ref: 'actions/upload-artifact',
    tag: 'v7.0.2',
    sha: 'cf430e030ddbb5b0abf93d22962f4752f3646cd9',
  },
} as const;

/** Shell guard of workflow step 3: sets `installed=false` when the runner is absent at the base. */
export const BOOTSTRAP_GUARD_SCRIPT = `RUNNER_DIR=.devdigest/runner
RUNNER_NAME=agent-runner
if [ -f "$RUNNER_DIR/$RUNNER_NAME.mjs" ]; then
  echo "installed=true" >> "$GITHUB_OUTPUT"
else
  echo "::notice::DevDigest CI not installed on base branch yet"
  echo "installed=false" >> "$GITHUB_OUTPUT"
fi`;

export interface WorkflowOptions {
  agentSlug: string;
  provider: string;
  triggers: string[];
  postAs: CiPostAs;
  ciFailOn: CiFailOn;
}

const indent = (block: string, spaces: number) =>
  block
    .split('\n')
    .map((l) => ' '.repeat(spaces) + l)
    .join('\n');

/** `pull_request` activity types GitHub accepts; anything else is refused before it reaches the YAML. */
const PULL_REQUEST_ACTIVITY_TYPES: ReadonlySet<string> = new Set([
  'assigned', 'unassigned', 'labeled', 'unlabeled', 'opened', 'edited', 'closed', 'reopened', 'synchronize',
  'converted_to_draft', 'locked', 'unlocked', 'enqueued', 'dequeued', 'milestoned', 'demilestoned',
  'ready_for_review', 'review_requested', 'review_request_removed', 'auto_merge_enabled', 'auto_merge_disabled',
]);

/** Deterministic workflow text (R3); secrets only as `${{ secrets.NAME }}` references. */
export function generateWorkflow(opts: WorkflowOptions): string {
  const secret = providerSecretName(opts.provider);
  if (!secret) throw new CiError('provider_unsupported', `provider_unsupported: ${opts.provider}`);
  const slug = sanitizeAgentSlug(opts.agentSlug);
  const unknown = opts.triggers.filter((t) => !PULL_REQUEST_ACTIVITY_TYPES.has(t));
  if (opts.triggers.length === 0 || unknown.length > 0) {
    throw new CiError('workflow_invalid', 'workflow_invalid: unsupported pull_request trigger', { triggers: unknown });
  }
  const types = opts.triggers.map((t) => JSON.stringify(t)).join(', ');
  const advisory = opts.ciFailOn === 'never';
  const { checkout, setupNode, uploadArtifact } = ACTION_PINS;
  const lines = [
    `# devdigest-workflow-format: ${WORKFLOW_FORMAT_VERSION}`,
    'name: DevDigest review',
    'on:',
    '  pull_request:',
    `    types: [${types}]`,
    'permissions:',
    '  contents: read',
    ...(opts.postAs === 'none' ? [] : ['  pull-requests: write']),
    'jobs:',
    '  review:',
    '    runs-on: ubuntu-24.04',
    '    timeout-minutes: 15',
    '    steps:',
    '      - name: Check out the base commit',
    `        uses: ${checkout.ref}@${checkout.sha} # ${checkout.tag}`,
    '        with:',
    '          ref: ${{ github.event.pull_request.base.sha }}',
    '          persist-credentials: false',
    '      - name: Set up Node.js',
    `        uses: ${setupNode.ref}@${setupNode.sha} # ${setupNode.tag}`,
    '        with:',
    '          node-version: 22',
    '      - name: Check that the runner is installed',
    '        id: guard',
    '        run: |',
    indent(BOOTSTRAP_GUARD_SCRIPT, 10),
    '      - name: Run DevDigest review',
    "        if: steps.guard.outputs.installed == 'true'",
    `        run: node .devdigest/runner/agent-runner.mjs --agent ${slug} --post-as ${opts.postAs}`,
    '        env:',
    '          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    `          ${secret}: \${{ secrets.${secret} }}`,
    '      - name: Upload review result',
    "        if: always() && steps.guard.outputs.installed == 'true'",
    `        uses: ${uploadArtifact.ref}@${uploadArtifact.sha} # ${uploadArtifact.tag}`,
    ...(advisory ? ['        continue-on-error: true'] : []),
    '        with:',
    '          name: devdigest-result-${{ github.run_attempt }}',
    '          path: devdigest-result.json',
    `          if-no-files-found: ${advisory ? 'warn' : 'error'}`,
  ];
  return lines.join('\n') + '\n';
}
