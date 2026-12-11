import type { OnboardingComponent } from '@devdigest/shared';
import type { ComponentEdge, DetectedComponents, Facts, ManifestFile, ScoredFile } from '../types.js';
import {
  CLIENT_PRIORITY,
  COMPOSE_FILES,
  DEPENDENCY_RULES,
  ENV_FILE,
  ENV_PREFIX_RULES,
  FRAMEWORK_RULES,
  IMAGE_RULES,
  KIND_RANK,
  ORM_RULES,
  SERVER_PRIORITY,
  type ComponentRule,
} from './component-rules.js';
import { parseComposeServices } from './compose.js';
import { redactText } from './redact.js';

const MAX_COMPONENTS = 12;
const MAX_EVIDENCE = 5;
const VERSION_RE = /^\d{1,4}(\.\d{1,4})?$/;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const keyOf = (r: ComponentRule): string => `${r.kind}\u0000${r.name}`;

/** Final guard of AC-15: only a strictly numeric version leaves the detector. */
function guard(v: string | null): string | null {
  return v !== null && VERSION_RE.test(v) ? v : null;
}

/** Leading numeric major of a framework semver range; null for `latest`, `*`, `workspace:*`, git URLs. */
export function majorOfRange(range: string): string | null {
  const m = /^(?:[\^~=v]|>=)*\s*(\d{1,4})(?=$|[.\s\-xX*])/.exec(range.trim());
  return m ? guard(m[1]!) : null;
}

/** Numeric major of a compose image tag (`16-alpine` -> `16`); null for `latest`, no tag, garbage. */
export function majorOfImageTag(tag: string | null): string | null {
  if (!tag) return null;
  const m = /^v?(\d{1,4})(?=$|[.\-_])/.exec(tag);
  return m ? guard(m[1]!) : null;
}

/** Repository name and tag of an image string; the tag is dropped when a digest is present. */
function imageParts(image: string): { repo: string; tag: string | null } {
  let s = image.trim().toLowerCase();
  let digest = false;
  const at = s.indexOf('@');
  if (at !== -1) {
    s = s.slice(0, at);
    digest = true;
  }
  const colon = s.lastIndexOf(':');
  const slash = s.lastIndexOf('/');
  if (colon > slash) {
    return { repo: s.slice(0, colon), tag: digest ? null : s.slice(colon + 1) };
  }
  return { repo: s, tag: null };
}

function imageRule(image: string): { rule: ComponentRule; tag: string | null } | null {
  const { repo, tag } = imageParts(image);
  const last = repo.split('/').pop() ?? '';
  const rule = IMAGE_RULES.get(last);
  return rule ? { rule, tag } : null;
}

/** Root manifests first, then every other manifest by path ascending (AC-8). */
function manifestOrder(a: string, b: string): number {
  const ra = a.includes('/') ? 1 : 0;
  const rb = b.includes('/') ? 1 : 0;
  return ra - rb || cmp(a, b);
}

function readDeps(text: string): Map<string, string> | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const out = new Map<string, string>();
  const rec = json as Record<string, unknown>;
  for (const field of ['dependencies', 'devDependencies']) {
    const block = rec[field];
    if (typeof block !== 'object' || block === null || Array.isArray(block)) continue;
    for (const [name, range] of Object.entries(block)) {
      if (typeof range === 'string' && !out.has(name)) out.set(name, range);
    }
  }
  return out;
}

interface Candidate {
  rule: ComponentRule;
  version: string | null;
  evidence: string[];
}

/** Build-context directory of a compose service -> the manifest path it would map to (lookup only, never read). */
function contextManifest(build: string): string | null {
  let ctx = build.trim();
  while (ctx.startsWith('./')) ctx = ctx.slice(2);
  ctx = ctx.replace(/\/+$/, '');
  if (ctx === '' || ctx === '.') return 'package.json';
  if (ctx.startsWith('/') || ctx.split('/').includes('..')) return null;
  return `${ctx}/package.json`;
}

/**
 * Pure, deterministic detector (system-diagram/AC-1..AC-11). Components come only from the closed
 * rule table applied to dependency names, compose image repositories and `.env.example` names;
 * never from README text, file or directory names, endpoints or model output.
 */
export function detectComponents(input: {
  manifests: ManifestFile[];
  facts: Facts;
  ranked: ScoredFile[];
}): DetectedComponents {
  const { facts } = input;
  const candidates = new Map<string, Candidate>();
  const pkgPicks = new Map<string, string[]>();
  const composeFiles: { path: string; text: string }[] = [];
  let orm: string | null = null;

  const evid = (ids: string[]): string[] => ids.filter((id) => facts.index.has(id)).slice(0, MAX_EVIDENCE);
  const add = (rule: ComponentRule, version: string | null, ids: string[]): void => {
    const evidence = evid(ids);
    if (evidence.length === 0) return;
    const key = keyOf(rule);
    const prev = candidates.get(key);
    if (!prev) {
      candidates.set(key, { rule, version: guard(version), evidence });
      return;
    }
    if (prev.version === null) prev.version = guard(version);
    for (const id of evidence) if (!prev.evidence.includes(id)) prev.evidence.push(id);
    prev.evidence = prev.evidence.slice(0, MAX_EVIDENCE);
  };

  const manifests = [...input.manifests].sort((a, b) => manifestOrder(a.path, b.path));
  for (const m of manifests) {
    const isPkg = m.path === 'package.json' || m.path.endsWith('/package.json');
    const isCompose = COMPOSE_FILES.includes(m.path);
    if (!isPkg && !isCompose) continue;
    const text = redactText(m.text).text;

    if (isCompose) {
      composeFiles.push({ path: m.path, text });
      for (const svc of parseComposeServices(text)) {
        const hit = svc.image ? imageRule(svc.image) : null;
        if (hit) add(hit.rule, majorOfImageTag(hit.tag), [`manifest:${m.path}`, `service:${svc.name}`]);
      }
      continue;
    }

    const deps = readDeps(text);
    if (!deps) continue;
    const isRoot = m.path === 'package.json';
    const top = m.path.split('/')[0]!;
    const ids = (dep: string): string[] => [
      `manifest:${m.path}`,
      ...(isRoot ? [`dep:${dep}`] : [`dir:${top}`]),
    ];

    const picks: string[] = [];
    for (const priority of [CLIENT_PRIORITY, SERVER_PRIORITY]) {
      const dep = priority.find((d) => deps.has(d));
      const rule = dep ? FRAMEWORK_RULES.get(dep) : undefined;
      if (dep && rule) {
        add(rule, majorOfRange(deps.get(dep)!), ids(dep));
        picks.push(keyOf(rule));
      }
    }
    pkgPicks.set(m.path, picks);

    for (const dep of [...deps.keys()].sort(cmp)) {
      const rule = DEPENDENCY_RULES.get(dep);
      if (rule) add(rule, null, ids(dep));
    }
    if (orm === null) {
      const found = ORM_RULES.find(([dep]) => deps.has(dep));
      if (found) orm = found[1];
    }
  }

  const envManifest = input.manifests.find((m) => m.path === ENV_FILE);
  if (envManifest) {
    for (const name of facts.envNames) {
      const hit = ENV_PREFIX_RULES.find(([prefix]) => name.startsWith(prefix));
      if (hit) add(hit[1], null, [`manifest:${ENV_FILE}`]);
    }
  }

  // Order (AC-8): kind rank, then name; cap 12; index = position.
  const kept = [...candidates.entries()]
    .sort(
      ([, a], [, b]) =>
        KIND_RANK.indexOf(a.rule.kind) - KIND_RANK.indexOf(b.rule.kind) || cmp(a.rule.name, b.rule.name),
    )
    .slice(0, MAX_COMPONENTS);
  const indexOf = new Map<string, number>();
  const components: OnboardingComponent[] = kept.map(([key, c], index) => {
    indexOf.set(key, index);
    return { index, kind: c.rule.kind, name: c.rule.name, version: c.version, evidence: c.evidence };
  });

  // Edges (AC-9).
  const edgeMap = new Map<string, ComponentEdge>();
  const link = (from: number | undefined, to: number | undefined): void => {
    if (from === undefined || to === undefined || from === to) return;
    edgeMap.set(`${from}:${to}`, { from, to, label: '' });
  };
  const primary = components.find((c) => c.kind === 'server');
  for (const c of components) {
    if (c.kind === 'client') link(c.index, primary?.index);
    if (c.kind === 'proxy') {
      for (const t of components) if (t.kind === 'client' || t.kind === 'server') link(c.index, t.index);
    }
    if (primary && ['auth', 'database', 'cache', 'queue', 'storage', 'email'].includes(c.kind)) {
      link(primary.index, c.index);
    }
  }
  for (const file of composeFiles) {
    const services = parseComposeServices(file.text);
    const serviceIndex = new Map<string, number | undefined>();
    for (const svc of services) {
      let key: string | null = null;
      const hit = svc.image ? imageRule(svc.image) : null;
      if (hit) key = keyOf(hit.rule);
      else if (svc.build) {
        const manifest = contextManifest(svc.build);
        const picks = manifest ? pkgPicks.get(manifest) : undefined;
        if (picks && picks.length === 1) key = picks[0]!;
      }
      serviceIndex.set(svc.name, key === null ? undefined : indexOf.get(key));
    }
    for (const svc of services) {
      for (const dep of svc.dependsOn) link(serviceIndex.get(svc.name), serviceIndex.get(dep));
    }
  }
  const edges = [...edgeMap.values()].sort((a, b) => a.from - b.from || a.to - b.to);
  if (primary && orm !== null) {
    for (const e of edges) {
      if (e.from === primary.index && components[e.to]!.kind === 'database') e.label = orm;
    }
  }
  return { components, edges };
}
