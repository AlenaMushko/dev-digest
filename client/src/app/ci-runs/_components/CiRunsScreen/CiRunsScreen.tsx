/* CiRunsScreen — the page chrome (AppShell + breadcrumb) around CiRunsView, so the view itself
   stays testable without the router / shell providers. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { AppShell } from "@/components/app-shell";
import { CiRunsView } from "../CiRunsView";

export function CiRunsScreen() {
  const t = useTranslations("ci");
  return (
    <AppShell crumb={[{ label: t("page.crumb") }]}>
      <CiRunsView />
    </AppShell>
  );
}
