import { describe, it, expect } from 'vitest';
import { generateWorkflow } from './workflow.js';

const base = { agentSlug: 'security-reviewer', provider: 'openai', postAs: 'github_review', ciFailOn: 'never' } as Parameters<typeof generateWorkflow>[0];

describe('generateWorkflow trigger allow-list (T34, workflow injection)', () => {
  it('accepts GitHub pull_request activity types', () => {
    expect(generateWorkflow({ ...base, triggers: ['opened', 'synchronize'] })).toContain('types: ["opened", "synchronize"]');
  });
  it('rejects free text, YAML/expression payloads and an empty list with workflow_invalid', () => {
    for (const bad of [['x\n  evil: 1'], ['${{ secrets.OPENAI_API_KEY }}'], ['opened, push'], []]) {
      expect(() => generateWorkflow({ ...base, triggers: bad }), JSON.stringify(bad)).toThrow(/workflow_invalid/);
    }
  });
});
