import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ProjectContextScreen } from "./_components/ProjectContextScreen";

/* Route: /repos/:repoId/context (Project Context, view-only). Thin server entry;
   the client screen (AppShell + view) lives in _components/ProjectContextScreen. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("context") };
}

export default async function ProjectContextPage({ params }: { params: Promise<{ repoId: string }> }) {
  const { repoId } = await params;
  return <ProjectContextScreen repoId={repoId} />;
}
