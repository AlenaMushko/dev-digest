import { describe, it, expect } from 'vitest';
import { redactText, addCounts } from '../src/modules/onboarding/domain/redact.js';
import { groundOutput } from '../src/modules/onboarding/domain/grounding.js';
import { buildFacts } from '../src/modules/onboarding/domain/facts.js';
import type { OnboardingLlmOutput } from '../src/modules/onboarding/llm-schema.js';
import type { Facts, GroundingContext } from '../src/modules/onboarding/types.js';

/** Spec: specs/onboarding-generator/spec.md AC-59, AC-60, EC-36, EC-37. All secrets below are fake fixtures. */

const GOOGLE = ('AIza' + 'abcdefghijklmnopqrstuvwxyz0123456789'.slice(0, 35));
const HIGH_ENTROPY = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD2fH4jL6nP8r'; // 40 distinct-ish chars, > 4.0 bits/char

const total = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);

describe('redactText', () => {
  const cases: [string, string, string, string][] = [
    ['pem', 'key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIE', '-----BEGIN RSA PRIVATE KEY-----', 'pem'],
    ['sk- key', 'OPENAI=sk-a1B2c3D4e5F6g7H8i9J0k1L2m3', 'sk-a1B2c3D4e5F6g7H8i9J0k1L2m3', 'sk'],
    ['sk_live_ key', 'stripe sk_live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2', 'sk_live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2', 'sk'],
    ['AWS access key', 'aws AKIAIOSFODNN7EXAMPLE here', 'AKIAIOSFODNN7EXAMPLE', 'aws'],
    ['GitHub ghp_ token', 'gh ghp_abcdefghijklmnopqrst1234 end', 'ghp_abcdefghijklmnopqrst1234', 'github'],
    ['GitHub fine-grained token', 'github_pat_abcdefghijklmnopqrstuvwx', 'github_pat_abcdefghijklmnopqrstuvwx', 'github'],
    ['Slack token', 'slack xoxb-123456789012-abcdefghijkl', 'xoxb-123456789012-abcdefghijkl', 'slack'],
    ['Google API key', `g ${GOOGLE} x`, GOOGLE, 'google'],
    [
      'JWT',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcDEF123_-sigxyz',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcDEF123_-sigxyz',
      'jwt',
    ],
    ['URL userinfo', 'url https://admin:hunter2pass@db.example.com/x', 'hunter2pass', 'url_userinfo'],
    ['password assignment', 'password = "SuperSecret123"', 'SuperSecret123', 'assignment'],
    ['api_key assignment', 'api_key: abcd1234efgh5678', 'abcd1234efgh5678', 'assignment'],
    ['TOKEN env assignment', 'TOKEN=abcdefgh12345', 'abcdefgh12345', 'assignment'],
    ['high-entropy token', `blob ${HIGH_ENTROPY} end`, HIGH_ENTROPY, 'entropy'],
  ];

  it.each(cases)('AC-59 redacts %s, replaces it with [REDACTED] and counts the class', (_n, input, secret, cls) => {
    const res = redactText(input);
    expect(res.text).not.toContain(secret);
    expect(res.text).toContain('[REDACTED]');
    expect(res.counts[cls]).toBeGreaterThanOrEqual(1);
  });

  it('AC-59 the assignment pattern replaces only the value and keeps the key', () => {
    const res = redactText('password = "SuperSecret123"');
    expect(res.text).toContain('password');
    expect(res.text).not.toContain('SuperSecret123');
  });

  it('AC-59 the URL userinfo pattern keeps the host', () => {
    const res = redactText('clone https://user:pw@git.example.com/repo.git');
    expect(res.text).toContain('git.example.com');
    expect(res.text).not.toContain('user:pw');
  });

  it('AC-59 counts per class', () => {
    const res = redactText(
      'a ghp_abcdefghijklmnopqrst1234 b ghp_zzzzzzzzzzzzzzzzzzzz9999 c AKIAIOSFODNN7EXAMPLE',
    );
    expect(res.counts.github).toBe(2);
    expect(res.counts.aws).toBe(1);
  });

  it('AC-59 leaves ordinary text, short values and low-entropy long tokens untouched', () => {
    const plain = 'Run pnpm install then pnpm dev. password=abc is short. ' + 'onboarding'.repeat(5) + ' ' + 'a'.repeat(40);
    const res = redactText(plain);
    expect(res.text).toBe(plain);
    expect(total(res.counts)).toBe(0);
  });

  it('AC-59 is idempotent and deterministic', () => {
    const input = `x ghp_abcdefghijklmnopqrst1234 y https://u:pw@h/z ${HIGH_ENTROPY}`;
    const once = redactText(input);
    expect(redactText(input)).toEqual(once);
    const twice = redactText(once.text);
    expect(twice.text).toBe(once.text);
    expect(total(twice.counts)).toBe(0);
  });

  it('AC-59 processes a 32 KiB adversarial input in linear time', () => {
    const adversarial = ['a'.repeat(32768), 'sk-' + 'a'.repeat(32000), ('password=' + 'x'.repeat(100) + ' ').repeat(300), 'A'.repeat(16000) + '!' + 'A'.repeat(16000)];
    for (const input of adversarial) {
      const t0 = Date.now();
      redactText(input);
      expect(Date.now() - t0).toBeLessThan(500);
    }
  });

  it('AC-59 addCounts sums per class without mutating its inputs', () => {
    const a = { github: 1, aws: 2 };
    const b = { github: 2, jwt: 1 };
    expect(addCounts(a, b)).toEqual({ github: 3, aws: 2, jwt: 1 });
    expect(a).toEqual({ github: 1, aws: 2 });
    expect(b).toEqual({ github: 2, jwt: 1 });
  });

  it('EC-36 (AC-59) a README token and https://user:pw@host are redacted and counted', () => {
    const readme = 'Deploy with token ghp_abcdefghijklmnopqrst1234 or clone https://user:pw@host.example/r.git';
    const res = redactText(readme);
    expect(res.text).not.toContain('ghp_abcdefghijklmnopqrst1234');
    expect(res.text).not.toContain('user:pw');
    expect(total(res.counts)).toBeGreaterThanOrEqual(2);
  });
});

describe('buildFacts redacts every extracted text before it enters the facts', () => {
  it('EC-36 (AC-59) secrets in a manifest script body and a README never reach the facts object', () => {
    const facts = buildFacts({
      manifests: [
        {
          path: 'package.json',
          text: JSON.stringify({
            name: 'app',
            scripts: { deploy: 'curl -H "x: ghp_abcdefghijklmnopqrst1234" https://user:pw@host.example/hook' },
          }),
        },
        { path: 'README.md', text: 'Use sk-a1B2c3D4e5F6g7H8i9J0k1L2m3 to log in' },
      ],
      ranked: [],
      edges: [],
      endpointFacts: [],
      topDirs: [],
    });
    const dump = JSON.stringify({ ...facts, index: [...facts.index.entries()] });
    expect(dump).not.toContain('ghp_abcdefghijklmnopqrst1234');
    expect(dump).not.toContain('user:pw');
    expect(dump).not.toContain('sk-a1B2c3D4e5F6g7H8i9J0k1L2m3');
    expect(facts.scripts.deploy).toContain('[REDACTED]');
  });
});

describe('groundOutput redacts LLM-produced strings (AC-60)', () => {
  const facts: Facts = {
    ecosystem: 'js_ts',
    packageManager: 'pnpm',
    engines: {},
    packageName: 'app',
    scripts: {},
    dependencies: ['express'],
    workspaceGlobs: [],
    packages: [],
    composeServices: [],
    makeTargets: [],
    envNames: [],
    topDirs: ['src'],
    endpoints: [],
    stack: [],
    manifestsRead: ['package.json'],
    index: new Map([
      ['file:src/server.ts', ['src/server.ts']],
      ['dep:express', ['express']],
    ]),
  };
  const ctx: GroundingContext = {
    facts,
    steps: [{ id: 'step:install', command: 'pnpm install' }],
    critical: [{ id: 'c0', path: 'src/server.ts', score: 1 }],
    reading: [],
    validFiles: new Set(['src/server.ts']),
    nodeCount: 1,
  };
  const empty: OnboardingLlmOutput = {
    statements: [],
    critical_explanations: [],
    reading_explanations: [],
    step_comments: [],
    tasks: [],
    diagram_labels: [],
  };
  const SECRET = 'ghp_abcdefghijklmnopqrst1234';

  it('AC-60 a secret in a statement, explanation or task is replaced by [REDACTED] and counted in redactionsOutput', () => {
    const res = groundOutput(
      {
        ...empty,
        statements: [{ type: 'stack', text: `Served by express, key ${SECRET}`, evidence: ['dep:express'] }],
        critical_explanations: [{ id: 'c0', text: `entry, key ${SECRET}` }],
        tasks: [
          {
            title: 'Read it',
            description: `Open the file, token ${SECRET}`,
            kind: 'read',
            evidence: ['file:src/server.ts'],
          },
        ],
      },
      ctx,
    );
    const dump = JSON.stringify({
      s: res.statements,
      c: [...res.criticalExplanations.entries()],
      t: res.tasks,
    });
    expect(dump).not.toContain(SECRET);
    expect(dump).toContain('[REDACTED]');
    expect(res.statements.length).toBe(1);
    expect(res.criticalExplanations.get('c0')).toContain('[REDACTED]');
    expect(res.tasks.length).toBe(1);
    expect(total(res.redactionsOutput)).toBeGreaterThanOrEqual(3);
    expect(res.redactionsOutput.github).toBeGreaterThanOrEqual(3);
  });

  it('AC-60 a secret in a run-step comment drops the comment instead of replacing the match', () => {
    const res = groundOutput(
      { ...empty, step_comments: [{ id: 'step:install', text: `install with ${SECRET}` }] },
      ctx,
    );
    expect(res.comments.has('step:install')).toBe(false);
    expect(res.dropped.comments).toBe(1);
    expect(JSON.stringify([...res.comments.entries()])).not.toContain(SECRET);
  });

  it('EC-37 (AC-60) a model that echoes a secret-looking string has it redacted before storage', () => {
    const res = groundOutput(
      {
        ...empty,
        statements: [{ type: 'stack', text: `Uses express with AKIAIOSFODNN7EXAMPLE and ${HIGH_ENTROPY}`, evidence: ['dep:express'] }],
      },
      ctx,
    );
    const text = res.statements[0]?.text ?? '';
    expect(text).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(text).not.toContain(HIGH_ENTROPY);
    expect(text).toContain('[REDACTED]');
    expect(res.redactionsOutput.aws).toBe(1);
    expect(res.redactionsOutput.entropy).toBe(1);
  });
});
