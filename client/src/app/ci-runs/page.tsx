import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CiRunsScreen } from "./_components/CiRunsScreen";

/* Route: /ci-runs (CI Runs). Thin server entry; the client view lives in _components/CiRunsView. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("ciRuns") };
}

export default function CiRunsPage() {
  return <CiRunsScreen />;
}
