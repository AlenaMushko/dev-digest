/** Pure state resolution for the results page. */

export type ScreenState =
  | { kind: "loading" }
  | { kind: "noPr" }
  | { kind: "notFound" }
  | { kind: "historyError" }
  | { kind: "noRun" }
  | { kind: "show"; runId: string };

/**
 * Decide what the results page shows from the URL (`pr`, `run`), the repo's PRs
 * and the PR's run history. A `pr` that is not a PR of this repo is `notFound`
 * (the query value is untrusted). A `run` param wins; otherwise the newest run
 * of the PR (history is newest first). Whether an explicit run really belongs
 * to the PR is checked by the view once that run is loaded.
 */
export function resolveScreen(input: {
  pr: string | null;
  run: string | null;
  pullIds: string[] | undefined;
  history: { status: "pending" | "error" | "success"; ids: string[] };
}): ScreenState {
  const { pr, run, pullIds, history } = input;
  if (!pr) return { kind: "noPr" };
  if (!pullIds) return { kind: "loading" };
  if (!pullIds.includes(pr)) return { kind: "notFound" };
  if (run) return { kind: "show", runId: run };
  if (history.status === "pending") return { kind: "loading" };
  if (history.status === "error") return { kind: "historyError" };
  const newest = history.ids[0];
  return newest ? { kind: "show", runId: newest } : { kind: "noRun" };
}
