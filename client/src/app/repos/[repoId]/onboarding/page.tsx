import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { OnboardingView } from "./_components/OnboardingView";

/* Route: /repos/:repoId/onboarding (Onboarding Tour). Thin server entry: the title comes from
   messages/en/meta.json, the app shell wraps the client view in _components/OnboardingView. */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: t("onboardingTour") };
}

export default async function OnboardingPage({ params }: { params: Promise<{ repoId: string }> }) {
  const { repoId } = await params;
  const t = await getTranslations("meta");
  return (
    <AppShell crumb={[{ label: t("onboardingTour") }]}>
      <OnboardingView repoId={repoId} />
    </AppShell>
  );
}
