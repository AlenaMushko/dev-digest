import type { OnboardingComponent } from "@devdigest/shared";
import { KIND_STROKE_VAR } from "./constants";

/** Mermaid node id `n<index>` → CSS variable name for its border. */
export function componentStrokes(components: OnboardingComponent[]): Record<string, string> {
  const strokes: Record<string, string> = {};
  for (const c of components) strokes[`n${c.index}`] = KIND_STROKE_VAR[c.kind];
  return strokes;
}

/** Names with versions in index order, `, ` separated (accessible name of the diagram). */
export function componentsLabelText(components: OnboardingComponent[]): string {
  return [...components]
    .sort((a, b) => a.index - b.index)
    .map((c) => (c.version ? `${c.name} ${c.version}` : c.name))
    .join(", ");
}
