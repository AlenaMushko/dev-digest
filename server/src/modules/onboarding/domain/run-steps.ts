import {
  COMPOSE_FILES,
  MAX_RUN_STEPS,
  SCRIPT_NAME_RE,
  SCRIPT_PRIORITY,
  TARGET_NAME_RE,
} from '../constants.js';
import type { Facts, RunStep } from '../types.js';

/**
 * Closed RUN_STEPS list (AC-6, AC-61): install, env, compose, priority root
 * scripts, priority Makefile targets, remaining scripts alphabetically; cap 10.
 * Script / target names failing their regex are excluded and counted; no
 * model or repo text is ever interpolated beyond a validated name.
 */
export function buildRunSteps(facts: Facts): { steps: RunStep[]; droppedCommands: number } {
  if (facts.ecosystem !== 'js_ts') return { steps: [], droppedCommands: 0 };

  const pm = facts.packageManager === 'pnpm' ? 'pnpm' : 'npm';
  const run = (name: string): string => (pm === 'pnpm' ? `pnpm ${name}` : `npm run ${name}`);

  let droppedCommands = 0;
  const scripts = Object.keys(facts.scripts).filter((n) => {
    if (SCRIPT_NAME_RE.test(n)) return true;
    droppedCommands += 1;
    return false;
  });
  const targets = facts.makeTargets.filter((n) => {
    if (TARGET_NAME_RE.test(n)) return true;
    droppedCommands += 1;
    return false;
  });

  const steps: RunStep[] = [{ id: 'step:install', command: `${pm} install` }];
  if (facts.manifestsRead.includes('.env.example')) {
    steps.push({ id: 'step:env', command: 'cp .env.example .env' });
  }
  if (COMPOSE_FILES.some((f) => facts.manifestsRead.includes(f))) {
    steps.push({ id: 'step:compose', command: 'docker compose up -d' });
  }

  const prioritised = new Set<string>();
  for (const name of SCRIPT_PRIORITY) {
    if (scripts.includes(name)) {
      prioritised.add(name);
      steps.push({ id: `step:script:${name}`, command: run(name) });
    }
  }
  for (const name of SCRIPT_PRIORITY) {
    if (targets.includes(name)) steps.push({ id: `step:make:${name}`, command: `make ${name}` });
  }
  for (const name of scripts.filter((n) => !prioritised.has(n)).sort()) {
    steps.push({ id: `step:script:${name}`, command: run(name) });
  }

  return { steps: steps.slice(0, MAX_RUN_STEPS), droppedCommands };
}
