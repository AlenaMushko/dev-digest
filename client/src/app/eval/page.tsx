import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { EvalDashboardView } from "./_components/EvalDashboardView";

/* Route: /eval (all-agents eval dashboard). */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("evalDashboard") };
}

export default function EvalPage() {
  return <EvalDashboardView />;
}
