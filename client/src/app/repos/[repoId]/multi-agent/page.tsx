import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { MultiAgentView } from "./_components/MultiAgentView";

/* Route: /repos/:repoId/multi-agent (Multi-Agent Review results). Thin server
   entry; the client view lives in _components/MultiAgentView. */
export async function generateMetadata(): Promise<Metadata> {
  const tm = await getTranslations("meta");
  return { title: tm("multiAgent") };
}

export default async function MultiAgentPage({ params }: { params: Promise<{ repoId: string }> }) {
  const { repoId } = await params;
  const t = await getTranslations("runs");
  return (
    <AppShell crumb={[{ label: t("page.crumb") }]}>
      <MultiAgentView repoId={repoId} />
    </AppShell>
  );
}
