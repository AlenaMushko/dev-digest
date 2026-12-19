import type { CiAttribution, CiResultArtifact } from '@devdigest/shared';

export interface AttributionCandidate {
  installationId: string;
  agentId: string;
  agentSlug: string | null;
  configFingerprint: string | null;
  activatedAt: Date | null;
  supersededAt: Date | null;
}

export interface Attribution {
  attribution: CiAttribution;
  installationId: string | null;
  agentId: string | null;
}

/**
 * AC-109: a run belongs to an installation only if the artifact's agent slug, its config
 * fingerprint and `[activated_at, superseded_at)` all match. Otherwise it stays unattributed —
 * never guessed onto another agent.
 */
export function attributeRun(
  artifact: CiResultArtifact,
  runCreatedAt: Date,
  candidates: AttributionCandidate[],
): Attribution {
  const t = runCreatedAt.getTime();
  const matches = candidates
    .filter(
      (c) =>
        c.agentSlug !== null &&
        c.agentSlug === artifact.agent &&
        c.configFingerprint !== null &&
        c.configFingerprint === artifact.config_fingerprint &&
        c.activatedAt !== null &&
        t >= c.activatedAt.getTime() &&
        (c.supersededAt === null || t < c.supersededAt.getTime()),
    )
    .sort((a, b) => b.activatedAt!.getTime() - a.activatedAt!.getTime());
  const hit = matches[0];
  return hit
    ? { attribution: 'confirmed', installationId: hit.installationId, agentId: hit.agentId }
    : { attribution: 'unattributed', installationId: null, agentId: null };
}
