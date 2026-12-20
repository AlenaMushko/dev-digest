import type { CiPostAs } from "@devdigest/shared";

/** Wizard steps in order; index = step number. */
export const STEPS = ["target", "preview", "configure", "install"] as const;
export type StepKey = (typeof STEPS)[number];

/** Targets: only GitHub Actions is selectable today (AC-2). */
export const TARGETS = [
  { key: "gha", enabled: true },
  { key: "circle", enabled: false },
  { key: "jenkins", enabled: false },
  { key: "cli", enabled: false },
] as const;

/** `pull_request` event types the Configure step offers (AC-21). */
export const TRIGGER_TYPES = ["opened", "synchronize", "reopened"] as const;
export const DEFAULT_TRIGGERS: readonly string[] = ["opened", "synchronize"];

export const POST_AS_OPTIONS: readonly { value: CiPostAs; labelKey: string }[] = [
  { value: "github_review", labelKey: "postAs.githubReview" },
  { value: "pr_comment", labelKey: "postAs.prComment" },
  { value: "none", labelKey: "postAs.none" },
];

export const WORKFLOW_PATH = ".github/workflows/devdigest-review.yml";
export const DOCS_URL = "https://docs.github.com/en/actions/writing-workflows/quickstart";
