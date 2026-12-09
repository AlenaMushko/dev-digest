import type { OnboardingComponent } from "@devdigest/shared";

/** Node border colour per component kind: CSS variable names only (no hard-coded colours). */
export const KIND_STROKE_VAR: Record<OnboardingComponent["kind"], string> = {
  client: "--border-strong",
  server: "--accent",
  proxy: "--warn",
  auth: "--warn",
  database: "--ok",
  cache: "--ok",
  queue: "--ok",
  storage: "--ok",
  email: "--ok",
};
