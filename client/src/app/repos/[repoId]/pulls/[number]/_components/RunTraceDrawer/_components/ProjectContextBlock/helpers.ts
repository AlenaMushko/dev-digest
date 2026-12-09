import type { ProjectContextSnapshot, ProjectContextSnapshotDoc } from "@devdigest/shared";

export type IncludedDoc = ProjectContextSnapshotDoc & { text: string };

/** Included documents (with stored text), in snapshot (= prompt) order. */
export function includedDocs(snapshot: ProjectContextSnapshot): IncludedDoc[] {
  return snapshot.documents.filter((d): d is IncludedDoc => d.status === "included" && d.text != null);
}

export function skippedDocs(snapshot: ProjectContextSnapshot): ProjectContextSnapshotDoc[] {
  return snapshot.documents.filter((d) => d.status === "skipped");
}

/** Included texts joined by a blank line, in prompt order. */
export function copyText(snapshot: ProjectContextSnapshot): string {
  return includedDocs(snapshot)
    .map((d) => d.text)
    .join("\n\n");
}

/** Modal body: per included document a `path · <tokens>` line followed by its text. */
export function modalText(snapshot: ProjectContextSnapshot, tokensLabel: (tokens: number) => string): string {
  return includedDocs(snapshot)
    .map((d) => `${d.path} · ${tokensLabel(d.tokens ?? 0)}\n${d.text}`)
    .join("\n\n");
}
