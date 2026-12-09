const byOrder = <T extends { order: number }>(rows: T[]): T[] =>
  rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.order - b.r.order || a.i - b.i).map((x) => x.r);

/**
 * Effective document set of an agent: its own documents first, then those
 * inherited from its skills (in the given skill order); first occurrence of a
 * path wins. Pure.
 */
export function resolveEffectiveSet(
  agentDocs: { path: string; order: number }[],
  skills: { skillId: string; name: string; docs: { path: string; order: number }[] }[],
): { path: string; origin: string; skillId: string | null }[] {
  const seen = new Set<string>();
  const out: { path: string; origin: string; skillId: string | null }[] = [];
  const add = (path: string, origin: string, skillId: string | null) => {
    if (seen.has(path)) return;
    seen.add(path);
    out.push({ path, origin, skillId });
  };
  for (const d of byOrder(agentDocs)) add(d.path, 'agent', null);
  for (const s of skills) for (const d of byOrder(s.docs)) add(d.path, s.name, s.skillId);
  return out;
}
