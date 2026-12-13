import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AgentDashboardView } from "../_components/AgentDashboardView";

/* Route: /eval/:agentId (single-agent eval dashboard). */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("evalAgent") };
}

export default async function EvalAgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  return <AgentDashboardView agentId={agentId} />;
}
