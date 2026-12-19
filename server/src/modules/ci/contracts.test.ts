import { describe, it, expect } from 'vitest';
import { CiResultArtifact, CiRun, CiExportInput, CiInstallationStatus } from '@devdigest/shared';
import { artifactOf } from '../../../test/helpers/ci.js';

/** Schema part of the Export-to-CI contracts (T12 owns them; these pin the behaviour). */
describe('CiResultArtifact contract (spec R6)', () => {
  it('AC-77: accepts a consistent completed artifact', () => {
    expect(CiResultArtifact.safeParse(artifactOf()).success).toBe(true);
  });

  it('AC-77: accepts a consistent failed artifact (verdict null, error_code set)', () => {
    const a = artifactOf({ execution_status: 'failed', verdict: null, error_code: 'llm_error', findings_count: null });
    expect(CiResultArtifact.safeParse(a).success).toBe(true);
  });

  it('AC-79: completed with a null verdict is rejected, never read as pass', () => {
    const r = CiResultArtifact.safeParse(artifactOf({ verdict: null }));
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.some((i) => i.path.join('.') === 'verdict')).toBe(true);
  });

  it('AC-79: completed with an invalid verdict value is rejected', () => {
    expect(CiResultArtifact.safeParse({ ...artifactOf(), verdict: 'approved' }).success).toBe(false);
  });

  it('AC-77: failed or skipped with a verdict is rejected', () => {
    for (const execution_status of ['failed', 'skipped'] as const) {
      const a = artifactOf({ execution_status, verdict: 'pass', error_code: 'fork_pr' });
      expect(CiResultArtifact.safeParse(a).success).toBe(false);
    }
  });

  it('AC-77: completed with an error_code, or failed without one, is rejected', () => {
    expect(CiResultArtifact.safeParse(artifactOf({ error_code: 'llm_error' })).success).toBe(false);
    expect(
      CiResultArtifact.safeParse(artifactOf({ execution_status: 'failed', verdict: null, error_code: null })).success,
    ).toBe(false);
  });

  it('AC-77: only schema_version 1 is accepted', () => {
    expect(CiResultArtifact.safeParse({ ...artifactOf(), schema_version: 2 }).success).toBe(false);
  });
});

describe('export request and run contracts', () => {
  it('AC-79: CiRun keeps verdict nullable and exposes agent_deleted', () => {
    const keys = Object.keys(CiRun.shape);
    expect(keys).toEqual(expect.arrayContaining(['verdict', 'execution_status', 'attribution', 'agent_deleted']));
  });

  it('AC-77: install statuses are exactly the R4 lifecycle', () => {
    expect([...CiInstallationStatus.options].sort()).toEqual(
      ['active', 'drifted', 'error', 'manual', 'outdated', 'pending_pr', 'replaced'],
    );
  });

  it('AC-8: confirm_replace and confirm_branch_reuse default to false', () => {
    const b = CiExportInput.parse({ repo: 'a/b' });
    expect(b.confirm_replace).toBe(false);
    expect(b.confirm_branch_reuse).toBe(false);
    expect(b.workflow_yaml).toBeNull();
  });
});
