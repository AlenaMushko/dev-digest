import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { ConfigureRunView } from "../_components/ConfigureRunView";

/* Route: /repos/:repoId/multi-agent/new (Configure run). Thin server entry; the
   client view (PR select, agent cards, estimates, launch) lives in
   _components/ConfigureRunView. */
export async function generateMetadata(): Promise<Metadata> {
  const tm = await getTranslations("meta");
  return { title: tm("multiAgentNew") };
}

export default async function ConfigureRunPage({ params }: { params: Promise<{ repoId: string }> }) {
  const { repoId } = await params;
  const t = await getTranslations("runs");
  return (
    <AppShell crumb={[{ label: t("page.crumb"), href: `/repos/${repoId}/multi-agent` }, { label: t("page.configure") }]}>
      <ConfigureRunView repoId={repoId} />
    </AppShell>
  );
}
