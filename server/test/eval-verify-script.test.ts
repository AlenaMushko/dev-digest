import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** AC-46 (static half): `verify:l06` is an explicit, model-free, Docker-free file list plus the contract check. */

const pkg = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const script = pkg.scripts['verify:l06'];

const MANDATORY = [
  'eval-case-validation',
  'eval-redaction',
  'eval-scoring',
  'eval-run-executor',
  'eval-draft',
  'eval-dashboard-builders',
  'eval-migration-guard',
];

describe('AC-46 verify:l06', () => {
  it('AC-46 is defined as a vitest run', () => {
    // the script exists and runs vitest once
    expect(script).toBeDefined();
    expect(script).toMatch(/vitest run/);
  });

  it('AC-46 lists test files explicitly: no glob, no directory, no filter flag', () => {
    const files = (script ?? '').match(/test\/[\w.-]+\.test\.ts/g) ?? [];
    // at least the seven mandatory suites are named
    expect(files.length).toBeGreaterThanOrEqual(7);
    // no glob characters anywhere in the vitest part
    const vitestPart = (script ?? '').split('&&')[0]!;
    expect(vitestPart).not.toMatch(/[*?{}[\]]/);
    // every listed file exists on disk
    expect(files.filter((f) => !existsSync(join(__dirname, '..', f)))).toEqual([]);
  });

  it('AC-46 includes every mandatory suite', () => {
    // each mandatory suite appears in the list
    for (const name of MANDATORY) expect({ name, listed: (script ?? '').includes(`test/${name}.test.ts`) }).toEqual({ name, listed: true });
  });

  it('AC-46 excludes Docker-bound and paid-report suites', () => {
    // the script must exist for the exclusions below to mean anything
    expect(script).toBeDefined();
    // no integration test (needs Docker)
    expect(script ?? '').not.toMatch(/\.it\.test/);
    // not the sensitivity report (needs the paid run)
    expect(script ?? '').not.toMatch(/eval-sensitivity-report/);
    // and not the sensitivity script itself
    expect(script ?? '').not.toMatch(/eval:sensitivity|eval-sensitivity\.ts/);
  });

  it('AC-46 ends with the contract drift check', () => {
    // the contract check runs after the tests
    expect(script ?? '').toMatch(/&&\s*bash\s+\.\.\/scripts\/check-contracts\.sh\s*$/);
  });
});
