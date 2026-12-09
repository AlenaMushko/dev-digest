import { ENV_NAME_RE, MAX_DEPENDENCIES, SERVICE_NAME_RE } from '../constants.js';
import type { EdgeRow, FileFactsRow } from '../../repo-intel/index.js';
import type { FactEndpoint, FactIndex, FactPackage, Facts, ManifestFile, ScoredFile } from '../types.js';
import { redactText } from './redact.js';

const MAX_LINE = 300;
const MAX_ITEMS = 200;
const ROOT_DIR = '(root)';

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqSorted(items: string[]): string[] {
  return [...new Set(items)].sort(cmp);
}

/** Variable NAMES of an `.env.example` (AC-3); values are discarded immediately. */
export function parseEnvNames(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let name = line.slice(0, eq).trim();
    if (name.startsWith('export ')) name = name.slice(7).trim();
    if (ENV_NAME_RE.test(name)) names.push(name);
  }
  return uniqSorted(names);
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function strMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>).sort(([a], [b]) => cmp(a, b))) {
    if (typeof val === 'string') out[k] = val.slice(0, MAX_LINE);
  }
  return out;
}

function strList(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && x.length <= MAX_LINE).slice(0, MAX_ITEMS)
    : [];
}

function workspacesOf(pkg: Record<string, unknown>): string[] {
  const w = pkg.workspaces;
  if (Array.isArray(w)) return strList(w);
  if (w && typeof w === 'object') return strList((w as Record<string, unknown>).packages);
  return [];
}

/** Items of the `packages:` list in a pnpm-workspace.yaml (line based, no YAML engine). */
function pnpmWorkspaceGlobs(text: string): string[] {
  const out: string[] = [];
  let inPackages = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const m = /^\s+-\s+(.+)$/.exec(line);
    if (m) out.push(m[1]!.trim().replace(/^['"]|['"]$/g, ''));
    else if (/^\S/.test(line)) inPackages = false;
  }
  return out.filter((g) => g.length > 0 && g.length <= MAX_LINE).slice(0, MAX_ITEMS);
}

/** Service names directly under the top-level `services:` key of a compose file. */
function composeServices(text: string): string[] {
  const out: string[] = [];
  let inServices = false;
  let indent = -1;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(raw)) continue;
    if (/^services\s*:/.test(raw)) {
      inServices = true;
      indent = -1;
      continue;
    }
    if (!inServices) continue;
    if (/^\S/.test(raw)) {
      inServices = false;
      continue;
    }
    const lead = raw.length - raw.trimStart().length;
    if (indent === -1) indent = lead;
    if (lead !== indent) continue;
    const m = /^\s+["']?([^\s:"']+)["']?\s*:/.exec(raw);
    if (m && SERVICE_NAME_RE.test(m[1]!)) out.push(m[1]!);
  }
  return out;
}

/** Plain targets (`name:` at line start, not `:=`, not dot-targets, not multi-target lines). */
function makeTargets(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.length > MAX_LINE) continue;
    const m = /^([^\s#:=.][^\s:=]*)\s*:(?!=)/.exec(line);
    if (m) out.push(m[1]!);
  }
  return out;
}

function stackFacts(path: string, text: string): string[] {
  const out: string[] = [];
  const pick = (re: RegExp, label: string): void => {
    const m = re.exec(text);
    if (m && m[1]!.length <= 80) out.push(`${label}: ${m[1]!.trim()}`);
  };
  if (path === 'pyproject.toml') {
    pick(/^name\s*=\s*"([^"\n]+)"/m, 'python project');
    pick(/^requires-python\s*=\s*"([^"\n]+)"/m, 'python');
  } else if (path === 'go.mod') {
    pick(/^module\s+(\S+)/m, 'go module');
    pick(/^go\s+(\S+)/m, 'go');
  } else if (path === 'Cargo.toml') {
    pick(/^name\s*=\s*"([^"\n]+)"/m, 'rust crate');
    pick(/^edition\s*=\s*"([^"\n]+)"/m, 'rust edition');
  }
  return out;
}

function topDirOf(path: string): string {
  const i = path.indexOf('/');
  return i === -1 ? ROOT_DIR : path.slice(0, i);
}

function packageManagerOf(pkg: Record<string, unknown> | null, hasPnpmWs: boolean): string {
  const field = pkg && typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
  const name = field.split('@')[0] ?? '';
  if (['pnpm', 'npm', 'yarn', 'bun'].includes(name)) return name;
  return hasPnpmWs ? 'pnpm' : 'npm';
}

/**
 * Deterministic facts object from manifests and the facade snapshot (AC-2,
 * AC-7): every manifest text is redacted before parsing (AC-59); env files
 * contribute names only (AC-3); no timestamps, random ids, or unsorted output.
 */
export function buildFacts(input: {
  manifests: ManifestFile[];
  ranked: ScoredFile[];
  edges: EdgeRow[];
  endpointFacts: FileFactsRow[];
  topDirs: string[];
}): Facts {
  const files = new Map<string, string>();
  for (const m of [...input.manifests].sort((a, b) => cmp(a.path, b.path))) {
    files.set(m.path, redactText(m.text).text);
  }

  const rootPkg = files.has('package.json') ? parseJson(files.get('package.json')!) : null;
  const wsYaml = files.get('pnpm-workspace.yaml');
  const lerna = files.has('lerna.json') ? parseJson(files.get('lerna.json')!) : null;

  const globs = [
    ...(rootPkg ? workspacesOf(rootPkg) : []),
    ...(wsYaml !== undefined ? pnpmWorkspaceGlobs(wsYaml) : []),
    ...(lerna ? strList(lerna.packages) : []),
  ];

  const workspacePkgPaths = [...files.keys()].filter((p) => /\/package\.json$/.test(p));
  const ecosystem: Facts['ecosystem'] = files.has('package.json') || workspacePkgPaths.length > 0 ? 'js_ts' : 'other';

  const packages: FactPackage[] = workspacePkgPaths
    .map((p) => {
      const dir = p.slice(0, -'/package.json'.length);
      const parsed = parseJson(files.get(p)!);
      const name = parsed && typeof parsed.name === 'string' ? parsed.name.slice(0, MAX_LINE) : null;
      let score = 0;
      for (const f of input.ranked) if (f.path.startsWith(`${dir}/`)) score += f.score;
      return { dir, name, score };
    })
    .sort((a, b) => cmp(a.dir, b.dir));

  const depNames = rootPkg
    ? uniqSorted([
        ...Object.keys(strMap(rootPkg.dependencies)),
        ...Object.keys(strMap(rootPkg.devDependencies)),
      ]).slice(0, MAX_DEPENDENCIES)
    : [];

  const composeText = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']
    .filter((p) => files.has(p))
    .map((p) => composeServices(files.get(p)!));

  const stack: string[] = [];
  for (const p of ['pyproject.toml', 'go.mod', 'Cargo.toml']) {
    if (files.has(p)) stack.push(...stackFacts(p, files.get(p)!));
  }

  const endpoints: FactEndpoint[] = input.endpointFacts
    .flatMap((f) => f.endpoints.map((value) => ({ value, file: f.path })))
    .sort((a, b) => cmp(a.value, b.value) || cmp(a.file, b.file));

  const facts: Facts = {
    ecosystem,
    packageManager: packageManagerOf(rootPkg, files.has('pnpm-workspace.yaml')),
    engines: rootPkg ? strMap(rootPkg.engines) : {},
    packageName: rootPkg && typeof rootPkg.name === 'string' ? rootPkg.name.slice(0, MAX_LINE) : null,
    scripts: rootPkg ? strMap(rootPkg.scripts) : {},
    dependencies: depNames,
    workspaceGlobs: uniqSorted(globs),
    packages,
    composeServices: uniqSorted(composeText.flat()),
    makeTargets: files.has('Makefile') ? uniqSorted(makeTargets(files.get('Makefile')!)) : [],
    envNames: files.has('.env.example') ? parseEnvNames(files.get('.env.example')!) : [],
    topDirs: uniqSorted(input.topDirs),
    endpoints,
    stack: uniqSorted(stack),
    manifestsRead: [...files.keys()],
    index: new Map(),
  };
  facts.index = buildIndex(facts, input.ranked, input.edges);
  return facts;
}

/** Fact-id registry: `file:`, `dir:`, `dep:`, `script:`, `target:`, `service:`, `endpoint:`, `edge:`, `manifest:`. */
function buildIndex(facts: Facts, ranked: ScoredFile[], edges: EdgeRow[]): FactIndex {
  const index: FactIndex = new Map();
  for (const f of ranked) index.set(`file:${f.path}`, [f.path]);
  for (const d of facts.topDirs) index.set(`dir:${d}`, [d]);
  for (const d of facts.dependencies) index.set(`dep:${d}`, [d]);
  for (const [n, cmd] of Object.entries(facts.scripts)) index.set(`script:${n}`, [n, cmd]);
  for (const t of facts.makeTargets) index.set(`target:${t}`, [t]);
  for (const s of facts.composeServices) index.set(`service:${s}`, [s]);
  for (const e of facts.endpoints) index.set(`endpoint:${e.value}`, [e.value, e.file]);
  for (const e of edges) {
    const from = topDirOf(e.from);
    const to = topDirOf(e.to);
    if (from !== to) index.set(`edge:${from}->${to}`, [from, to]);
  }
  for (const m of facts.manifestsRead) index.set(`manifest:${m}`, [m]);
  return index;
}

/** Values of a fact id, `undefined` when the id does not exist (own entries only). */
export function factValues(facts: Facts, id: string): string[] | undefined {
  return facts.index.get(id);
}
