/** The slice of the `pull_request` event payload the runner trusts (R5 step 2). */
export interface PrEvent {
  prNumber: number;
  headSha: string;
  /** null when GitHub omitted it — treated as a fork (fail closed). */
  headRepo: string | null;
  baseSha: string;
  baseRepo: string;
  repository: string;
  repositoryId: number;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export function parseEvent(bytes: Uint8Array | null): PrEvent | null {
  if (!bytes) return null;
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  const root = rec(json);
  const pr = rec(root?.pull_request);
  const head = rec(pr?.head);
  const base = rec(pr?.base);
  const repository = rec(root?.repository);
  const baseRepo = str(rec(base?.repo)?.full_name);
  const number = pr?.number;
  const headSha = str(head?.sha);
  const baseSha = str(base?.sha);
  if (typeof number !== 'number' || !headSha || !baseSha || !baseRepo) return null;
  const id = repository?.id ?? rec(base?.repo)?.id;
  return {
    prNumber: number,
    headSha,
    headRepo: str(rec(head?.repo)?.full_name),
    baseSha,
    baseRepo,
    repository: str(repository?.full_name) ?? baseRepo,
    repositoryId: typeof id === 'number' ? id : 0,
  };
}

/** Conservative fork rule: anything but an exact same-repository match is a fork. */
export const isFork = (e: PrEvent): boolean => e.headRepo === null || e.headRepo !== e.baseRepo;
