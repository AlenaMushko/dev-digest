import { parse } from 'yaml';
import { AgentManifest, type CiFailOn } from '@devdigest/shared';
import { sanitizeAgentSlug, manifestPath, skillPath, MEMORY_PATH } from '../service/snapshot.js';
import { fingerprintFiles } from './fingerprint.js';

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FAIL_ON = new Set(['never', 'critical', 'warning', 'any']);

export interface LoadedConfig {
  manifest: AgentManifest;
  skills: { slug: string; body: string }[];
  memory: string[];
  /** SHA-256 over the manifest file and the skill files it lists (R6, AC-109). */
  fingerprint: string;
}

const dec = new TextDecoder();

/** Best-effort `ci_fail_on` from raw manifest bytes, so even early failures use the right exit mode. */
export function peekFailOn(bytes: Uint8Array | null): CiFailOn {
  try {
    const v = (parse(dec.decode(bytes ?? new Uint8Array())) as { ci_fail_on?: unknown } | null)?.ci_fail_on;
    if (typeof v === 'string' && FAIL_ON.has(v)) return v as CiFailOn;
  } catch {
    /* fall through to the blocking default */
  }
  return 'critical';
}

/**
 * Loads exactly `.devdigest/agents/<slug>.yaml` and the skills it lists (AC-108). No directory
 * is enumerated; any absent or invalid piece → null (`config_invalid`).
 */
export async function loadConfig(
  readFile: (path: string) => Promise<Uint8Array | null>,
  slug: string,
  manifestBytes: Uint8Array | null,
): Promise<LoadedConfig | null> {
  if (!manifestBytes) return null;
  let parsed: ReturnType<typeof AgentManifest.safeParse>;
  try {
    parsed = AgentManifest.safeParse(parse(dec.decode(manifestBytes)));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  const manifest = parsed.data;
  if (sanitizeAgentSlug(manifest.name) !== slug) return null;
  const files = [{ path: manifestPath(slug), bytes: manifestBytes }];
  const skills: LoadedConfig['skills'] = [];
  for (const s of manifest.skills) {
    if (!SLUG.test(s)) return null;
    const bytes = await readFile(skillPath(s));
    if (!bytes) return null;
    skills.push({ slug: s, body: dec.decode(bytes) });
    files.push({ path: skillPath(s), bytes });
  }
  const mem = await readFile(MEMORY_PATH);
  const memory = mem
    ? dec.decode(mem).split('\n').map((l) => l.trim()).filter(Boolean)
    : [];
  return { manifest, skills, memory, fingerprint: fingerprintFiles(files) };
}

export const slugFromArgv = (argv: string[], flag: string): string | null => {
  const i = argv.indexOf(flag);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : null;
};
export const validAgentSlug = (s: string | null): s is string => s !== null && SLUG.test(s);
