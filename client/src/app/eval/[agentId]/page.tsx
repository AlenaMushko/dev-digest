import { AgentDashboardView } from "../_components/AgentDashboardView";

/** Stub route — metadata and layout land in T13. */
export default async function EvalAgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  return <AgentDashboardView agentId={agentId} />;
}
